import { MarkdownView, Notice, setIcon } from "obsidian";
import { AgentLoop } from "../../agent/agentLoop";
import type { ChatMessage } from "../../llm/types";
import type ObsidianPilotPlugin from "../../main";
import { listAllModelChoices, resolveActiveProfile, type AgentMode } from "../../settings";
import {
  extractMentionedSkillSlugs,
  formatSelectedSkillsPrompt,
  type SkillDefinition
} from "../../skills/skillsStore";
import {
  deriveChatTitle,
  saveChatAsNote,
  type ChatSessionRecord,
  type SavedUiMessage
} from "../../storage/chatHistoryStore";
import { openDiffPreviewModal } from "../modals/DiffPreviewModal";
import { ComposerView } from "./ComposerView";
import { MessageListView } from "./MessageListView";

function renderAnimatedCat(parent: HTMLElement): void {
  const stage = parent.createDiv({ cls: "pilot-cat-stage" });
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 180 150");
  svg.setAttribute("class", "pilot-cat-svg");
  svg.setAttribute("aria-hidden", "true");

  svg.innerHTML = `
    <ellipse cx="90" cy="134" rx="44" ry="7" class="pilot-cat-shadow" />
    <path d="M124 114 C150 112, 156 88, 144 76 C137 69, 130 76, 136 84 C142 92, 136 104, 122 105" class="pilot-cat-tail" />
    <g class="pilot-cat-body-group">
      <ellipse cx="90" cy="106" rx="36" ry="26" class="pilot-cat-fill" />
      <ellipse cx="90" cy="112" rx="20" ry="15" class="pilot-cat-belly" />
      <g class="pilot-cat-head-group">
        <path d="M60 66 L54 34 L78 52 Z" class="pilot-cat-fill" />
        <path d="M62 60 L58 41 L74 52 Z" class="pilot-cat-ear-inner" />
        <path d="M120 66 L126 34 L102 52 Z" class="pilot-cat-fill" />
        <path d="M118 60 L122 41 L106 52 Z" class="pilot-cat-ear-inner" />
        <ellipse cx="90" cy="70" rx="34" ry="28" class="pilot-cat-fill" />
        <ellipse cx="67" cy="76" rx="5.5" ry="3.2" class="pilot-cat-blush" />
        <ellipse cx="113" cy="76" rx="5.5" ry="3.2" class="pilot-cat-blush" />
        <g class="pilot-cat-eyes">
          <circle cx="76" cy="68" r="3.6" class="pilot-cat-eye" />
          <circle cx="104" cy="68" r="3.6" class="pilot-cat-eye" />
          <circle cx="77.2" cy="66.8" r="1.2" class="pilot-cat-shine" />
          <circle cx="105.2" cy="66.8" r="1.2" class="pilot-cat-shine" />
        </g>
        <path d="M87 74 L93 74 L90 78 Z" class="pilot-cat-nose" />
        <path d="M84 80 Q87 83 90 79 Q93 83 96 80" class="pilot-cat-mouth" />
        <line x1="50" y1="71" x2="64" y2="73" class="pilot-cat-whisker" />
        <line x1="49" y1="77" x2="64" y2="77" class="pilot-cat-whisker" />
        <line x1="116" y1="73" x2="130" y2="71" class="pilot-cat-whisker" />
        <line x1="116" y1="77" x2="131" y2="77" class="pilot-cat-whisker" />
      </g>
      <ellipse cx="75" cy="127" rx="8" ry="5" class="pilot-cat-paw" />
      <ellipse cx="105" cy="127" rx="8" ry="5" class="pilot-cat-paw" />
    </g>
  `;
  stage.appendChild(svg);
}

export class ChatShellView {
  private readonly shellEl: HTMLElement;
  private readonly historyDrawerEl: HTMLElement;
  private readonly historyListEl: HTMLElement;
  private readonly emptyStateEl: HTMLElement;
  private readonly messageList: MessageListView;
  private readonly composer: ComposerView;

  private sessionId = `chat_${Date.now()}`;
  private uiMessages: SavedUiMessage[] = [];
  private llmHistory: ChatMessage[] = [];
  private mode: AgentMode;
  private isGenerating = false;
  private abortController: AbortController | null = null;
  private cachedSkills: SkillDefinition[] = [];
  private skillsLoaded = false;
  private unsubSettings: () => void;
  private activeLeafEventRef: ReturnType<typeof this.plugin.app.workspace.on>;

  constructor(
    containerEl: HTMLElement,
    private readonly plugin: ObsidianPilotPlugin
  ) {
    this.mode = plugin.settings.defaultMode;
    this.shellEl = containerEl.createDiv({ cls: "pilot-shell" });

    // Modern Header
    const topbar = this.shellEl.createDiv({ cls: "pilot-topbar" });
    const titleGroup = topbar.createDiv({ cls: "pilot-topbar-title" });
    const logoBadge = titleGroup.createSpan({ cls: "pilot-brand-badge" });
    setIcon(logoBadge, "go-pilot-logo");
    titleGroup.createSpan({ cls: "pilot-brand-name", text: "Go Pilot" });

    const actions = topbar.createDiv({ cls: "pilot-topbar-actions" });
    this.addTopBtn(actions, "plus", "New chat", () => this.handleNewChat());
    this.addTopBtn(actions, "download", "Save chat as note", () => void this.handleSaveAsNote());
    const historyBtn = this.addTopBtn(actions, "history", "Chat history", () =>
      void this.toggleHistoryDrawer(historyBtn)
    );
    this.addTopBtn(actions, "settings", "Open Settings", () => this.plugin.openPluginSettings());

    // Hidden-folder history drawer
    this.historyDrawerEl = this.shellEl.createDiv({ cls: "pilot-history-drawer" });
    this.historyDrawerEl.hide();
    const hHeader = this.historyDrawerEl.createDiv({ cls: "pilot-history-header" });
    hHeader.createSpan({ text: "Recent Chats" });
    const closeHistBtn = hHeader.createEl("button", {
      cls: "pilot-action-btn",
      attr: { type: "button", title: "Close history" }
    });
    setIcon(closeHistBtn, "x");
    closeHistBtn.addEventListener("click", () => {
      this.historyDrawerEl.hide();
      historyBtn.removeClass("is-active");
    });
    this.historyListEl = this.historyDrawerEl.createDiv({ cls: "pilot-history-list" });

    // Empty state: Animated Cat (no "How can I help" box)
    this.emptyStateEl = this.shellEl.createDiv({ cls: "pilot-empty-state" });
    renderAnimatedCat(this.emptyStateEl);

    // Message list
    this.messageList = new MessageListView(this.shellEl, this.plugin.app, {
      onCopy: (text) => {
        void navigator.clipboard?.writeText(text);
        new Notice("Copied to clipboard.");
      },
      onInsertAtCursor: (text) => this.handleInsertAtCursor(text),
      onRegenerate: (idx) => this.handleRegenerate(idx),
      onDelete: (idx) => this.handleDeleteMsg(idx)
    });
    this.messageList.hide();

    // Composer
    this.composer = new ComposerView(this.shellEl, this.plugin.app, this.mode, {
      onSend: (text) => void this.runTurn(text, this.uiMessages, this.llmHistory),
      onStop: () => this.abortController?.abort(),
      onModelChange: (key) => {
        this.plugin.settings.activeModelKey = key;
        void this.plugin.saveSettings();
      },
      onModeChange: (m) => {
        this.mode = m;
      },
      getModelChoices: () => listAllModelChoices(this.plugin.settings),
      getActiveModelKey: () => this.plugin.settings.activeModelKey,
      getPrompts: () => this.plugin.settings.customPrompts,
      loadSkills: () => this.ensureSkillsLoaded()
    });

    this.unsubSettings = this.plugin.subscribeSettings(() => {
      this.composer.refreshModels();
      this.skillsLoaded = false;
      this.cachedSkills = [];
    });
    this.activeLeafEventRef = this.plugin.app.workspace.on("active-leaf-change", () => {
      this.composer.setActiveFile(this.plugin.app.workspace.getActiveFile());
    });
  }

  destroy(): void {
    this.abortController?.abort();
    this.unsubSettings();
    this.plugin.app.workspace.offref(this.activeLeafEventRef);
    this.messageList.destroy();
  }

  private addTopBtn(parent: HTMLElement, icon: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: "clickable-icon pilot-icon-btn",
      attr: { type: "button", "aria-label": title, title }
    });
    setIcon(btn, icon);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private syncPanels(): void {
    if (this.uiMessages.length === 0 && !this.isGenerating) {
      this.emptyStateEl.show();
      this.messageList.hide();
    } else {
      this.emptyStateEl.hide();
      this.messageList.show();
      this.messageList.renderMessages(this.uiMessages);
    }
  }

  private async toggleHistoryDrawer(btn: HTMLButtonElement): Promise<void> {
    if (this.historyDrawerEl.isShown()) {
      this.historyDrawerEl.hide();
      btn.removeClass("is-active");
      return;
    }
    btn.addClass("is-active");
    await this.renderHistoryList();
    this.historyDrawerEl.show();
  }

  private async renderHistoryList(): Promise<void> {
    this.historyListEl.empty();
    const sessions = await this.plugin.getChatHistory();
    if (sessions.length === 0) {
      this.historyListEl.createDiv({ cls: "pilot-history-empty", text: "No saved chats yet." });
      return;
    }

    for (const s of sessions) {
      const row = this.historyListEl.createDiv({ cls: "pilot-history-item" });
      const loadBtn = row.createEl("button", { cls: "pilot-history-load", attr: { type: "button" } });
      const meta = loadBtn.createDiv({ cls: "pilot-history-meta" });
      meta.createDiv({ cls: "pilot-history-title", text: s.title });
      const d = new Date(s.updatedAt);
      const count = s.messages.filter((m) => m.role === "user").length;
      meta.createDiv({
        cls: "pilot-history-date",
        text: `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} • ${count} msg${count === 1 ? "" : "s"}`
      });
      loadBtn.addEventListener("click", () => {
        this.sessionId = s.id;
        this.uiMessages = s.messages;
        this.llmHistory = [];
        this.historyDrawerEl.hide();
        this.syncPanels();
      });

      const delBtn = row.createEl("button", {
        cls: "pilot-action-btn",
        attr: { type: "button", title: "Delete chat" }
      });
      setIcon(delBtn, "trash-2");
      delBtn.addEventListener("click", async () => {
        await this.plugin.deleteChatSession(s.id);
        await this.renderHistoryList();
      });
    }
  }

  private async ensureSkillsLoaded(): Promise<SkillDefinition[]> {
    if (!this.skillsLoaded) {
      this.cachedSkills = await this.plugin.skillsStore.listSkills();
      this.skillsLoaded = true;
    }
    return this.cachedSkills;
  }

  private async buildSystemPrompt(userText: string): Promise<{ systemPrompt: string; matchedSkills: SkillDefinition[] }> {
    const parts: string[] = [
      "You are Go Pilot, an autonomous AI assistant inside Obsidian (Phone & PC).",
      "You can read, search, edit, organize notes, manage frontmatter, create/apply templates (Templater/Core), run Dataview queries, manage Tasks & Canvas, and execute Obsidian/plugin commands.",
      "Always inspect existing notes before editing. Prefer move_or_rename when reorganizing so wikilinks stay updated."
    ];

    const ctx = this.composer.getContext();
    if (ctx.includeActiveNote && ctx.activeFile) {
      const content = await this.plugin.app.vault.cachedRead(ctx.activeFile);
      parts.push(`Active note (${ctx.activeFile.path}):\n\`\`\`markdown\n${content.slice(0, 6000)}\n\`\`\``);
    }

    for (const note of ctx.attached.notes) {
      const content = await this.plugin.app.vault.cachedRead(note);
      parts.push(`Attached note (${note.path}):\n\`\`\`markdown\n${content.slice(0, 4000)}\n\`\`\``);
    }

    if (ctx.attached.folders.length > 0) {
      parts.push(`Attached folders: ${ctx.attached.folders.join(", ")}`);
    }

    if (this.plugin.settings.customSystemPrompt.trim()) {
      parts.push(`User instructions:\n${this.plugin.settings.customSystemPrompt.trim()}`);
    }

    // 100% lazy: only read skills from disk if user actually mentioned #skill-name
    let matchedSkills: SkillDefinition[] = [];
    const requestedSlugs = extractMentionedSkillSlugs(userText, ctx.attached.skills);
    if (requestedSlugs.length > 0) {
      const skills = await this.ensureSkillsLoaded();
      const selected = await formatSelectedSkillsPrompt(skills, requestedSlugs, (p) =>
        this.plugin.app.vault.adapter.read(p)
      );
      if (selected.prompt) {
        parts.push(selected.prompt);
      }
      matchedSkills = selected.matched;
    }

    return { systemPrompt: parts.join("\n\n"), matchedSkills };
  }

  private async persistCurrentSession(msgs: SavedUiMessage[]): Promise<void> {
    if (msgs.length === 0) return;
    const record: ChatSessionRecord = {
      id: this.sessionId,
      title: deriveChatTitle(msgs),
      updatedAt: Date.now(),
      messages: msgs
    };
    await this.plugin.saveChatSession(record);
  }

  private async runTurn(
    userText: string,
    existingUi: SavedUiMessage[],
    existingHistory: ChatMessage[]
  ): Promise<void> {
    const profile = resolveActiveProfile(this.plugin.settings);
    if (!profile) {
      new Notice("No AI model configured yet. Add a provider in Go Pilot settings.");
      this.plugin.openPluginSettings();
      return;
    }
    if (
      !profile.apiKey.trim() &&
      !profile.baseUrl.includes("localhost") &&
      !profile.baseUrl.includes("127.0.0.1")
    ) {
      new Notice(`Please add an API key for ${profile.name} in Settings.`);
      this.plugin.openPluginSettings();
      return;
    }

    const userMsg: SavedUiMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      content: userText
    };
    this.uiMessages = [...existingUi, userMsg];
    this.isGenerating = true;
    this.composer.setGenerating(true);
    this.syncPanels();
    this.messageList.startTurn("Thinking...");

    const { systemPrompt, matchedSkills } = await this.buildSystemPrompt(userText);
    const historyForRun: ChatMessage[] =
      existingHistory.length === 0
        ? [{ role: "system", content: systemPrompt }, { role: "user", content: userText }]
        : [{ role: "system", content: systemPrompt }, ...existingHistory.slice(1), { role: "user", content: userText }];

    const controller = new AbortController();
    this.abortController = controller;

    const toolEvents: NonNullable<SavedUiMessage["toolEvents"]> = matchedSkills.map((sk) => ({
      id: `skill_${sk.slug}_${Date.now()}`,
      name: "skill_loaded",
      args: { slug: sk.slug, path: sk.path },
      status: "done"
    }));
    let liveStream = "";

    const loop = new AgentLoop(this.plugin.llmClient, this.plugin.toolRegistry, {
      app: this.plugin.app,
      defaultTemplateFolder: this.plugin.settings.defaultTemplateFolder,
      autoApproveEdits: this.plugin.settings.autoApproveEdits,
      requestDiffApproval: (filePath, originalContent, newContent) =>
        openDiffPreviewModal(this.plugin.app, {
          filePath,
          originalContent,
          newContent,
          onAutoAcceptToggle: (enabled) => {
            this.plugin.settings.autoApproveEdits = enabled;
            void this.plugin.saveSettings();
          }
        })
    });

    try {
      const finalHistory = await loop.run({
        profile,
        messages: historyForRun,
        maxSteps: this.plugin.settings.maxAgentSteps,
        allowTools: this.mode === "agent",
        autoApproveEdits: this.plugin.settings.autoApproveEdits,
        autoApproveCommands: this.plugin.settings.autoApproveCommands,
        signal: controller.signal,
        onEvent: (ev) => {
          if (ev.type === "thinking") {
            liveStream = "";
            this.messageList.setStatus(`Step ${ev.step}...`);
          } else if (ev.type === "text_delta") {
            liveStream += ev.delta;
            this.messageList.appendStreamText(liveStream);
          } else if (ev.type === "tool_call") {
            toolEvents.push({
              id: ev.toolCall.id,
              name: ev.toolCall.name,
              args: ev.toolCall.arguments,
              status: "running"
            });
            this.messageList.addLiveToolCall(ev.toolCall);
            this.messageList.setStatus(`Running ${ev.toolCall.name}...`);
          } else if (ev.type === "tool_result") {
            const target = toolEvents.find((t) => t.id === ev.toolCall.id);
            if (target) {
              target.status = ev.isError ? "error" : "done";
              target.result = ev.result;
            }
            this.messageList.updateLiveToolResult(ev.toolCall.id, ev.result, ev.isError);
          }
        },
        requestApproval: (toolCall) => this.messageList.promptApproval(toolCall)
      });

      const lastAssistant = [...finalHistory].reverse().find((m) => m.role === "assistant");
      const assistantMsg: SavedUiMessage = {
        id: `a_${Date.now()}`,
        role: "assistant",
        content: lastAssistant?.content || liveStream || "(Done)",
        toolEvents: toolEvents.length > 0 ? [...toolEvents] : undefined
      };

      this.uiMessages = [...this.uiMessages, assistantMsg];
      this.llmHistory = finalHistory;
      await this.persistCurrentSession(this.uiMessages);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.uiMessages = [...this.uiMessages, { id: `e_${Date.now()}`, role: "error", content: msg }];
      await this.persistCurrentSession(this.uiMessages);
    } finally {
      this.isGenerating = false;
      this.abortController = null;
      this.composer.setGenerating(false);
      this.messageList.endTurn();
      this.syncPanels();
    }
  }

  private handleNewChat(): void {
    this.abortController?.abort();
    this.sessionId = `chat_${Date.now()}`;
    this.uiMessages = [];
    this.llmHistory = [];
    this.composer.clearAttached();
    this.historyDrawerEl.hide();
    this.syncPanels();
  }

  private async handleSaveAsNote(): Promise<void> {
    if (this.uiMessages.length === 0) {
      new Notice("Nothing to save yet.");
      return;
    }
    const file = await saveChatAsNote(this.plugin.app, this.plugin.settings.chatSaveFolder, {
      id: this.sessionId,
      title: deriveChatTitle(this.uiMessages),
      updatedAt: Date.now(),
      messages: this.uiMessages
    });
    new Notice(`Saved chat to ${file.path}`);
  }

  private handleInsertAtCursor(text: string): void {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.editor) {
      new Notice("Open a Markdown note to insert at cursor.");
      return;
    }
    view.editor.replaceSelection(text);
    new Notice("Inserted into active note.");
  }

  private handleRegenerate(assistantIdx: number): void {
    const prevUserIdx = this.uiMessages.slice(0, assistantIdx).reverse().findIndex((m) => m.role === "user");
    if (prevUserIdx === -1) return;
    const actualUserIdx = assistantIdx - 1 - prevUserIdx;
    const userPrompt = this.uiMessages[actualUserIdx].content;
    const trimmedUi = this.uiMessages.slice(0, actualUserIdx);
    this.llmHistory = [];
    void this.runTurn(userPrompt, trimmedUi, []);
  }

  private handleDeleteMsg(idx: number): void {
    this.uiMessages = this.uiMessages.filter((_, i) => i !== idx);
    this.syncPanels();
    void this.persistCurrentSession(this.uiMessages);
  }
}
