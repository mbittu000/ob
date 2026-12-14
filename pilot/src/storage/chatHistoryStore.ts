import { TFile, normalizePath, type App } from "obsidian";

export interface SavedUiMessage {
  id: string;
  role: "user" | "assistant" | "error";
  content: string;
  toolEvents?: Array<{
    id: string;
    name: string;
    args: Record<string, unknown>;
    status: "running" | "done" | "error";
    result?: string;
  }>;
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  updatedAt: number;
  messages: SavedUiMessage[];
}

export function sanitizeSessionId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, "_");
  return cleaned || `chat_${Date.now()}`;
}

export function deriveChatTitle(messages: SavedUiMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  if (!firstUser) return "New Chat";
  const singleLine = firstUser.content.replace(/\s+/g, " ").trim();
  return singleLine.length > 48 ? `${singleLine.slice(0, 48)}…` : singleLine;
}

export function formatChatAsMarkdown(session: ChatSessionRecord): string {
  const dateStr = new Date(session.updatedAt).toISOString();
  const lines: string[] = [
    "---",
    `title: "${session.title.replace(/"/g, '\\"')}"`,
    `updated: ${dateStr}`,
    "tags: [pilot-chat]",
    "---",
    "",
    `# ${session.title}`,
    ""
  ];

  for (const msg of session.messages) {
    if (msg.role === "user") {
      lines.push("## User", "", msg.content, "");
    } else if (msg.role === "assistant") {
      lines.push("## Assistant", "", msg.content, "");
    }
  }
  return lines.join("\n");
}

export async function saveChatAsNote(
  app: App,
  folder: string,
  session: ChatSessionRecord
): Promise<TFile> {
  const cleanFolder = normalizePath(folder || "Pilot Chats");
  if (!app.vault.getAbstractFileByPath(cleanFolder)) {
    await app.vault.createFolder(cleanFolder);
  }
  const safeTitle = session.title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 60) || "Chat";
  const stamp = new Date().toISOString().slice(0, 10);
  let path = normalizePath(`${cleanFolder}/${stamp} ${safeTitle}.md`);
  if (app.vault.getAbstractFileByPath(path)) {
    path = normalizePath(`${cleanFolder}/${stamp} ${safeTitle} (${Date.now()}).md`);
  }
  return app.vault.create(path, formatChatAsMarkdown(session));
}

export class HiddenChatHistoryStore {
  constructor(
    private readonly app: App,
    private readonly getFolder: () => string
  ) {}

  private folderPath(): string {
    const raw = normalizePath(this.getFolder().trim() || ".obsidian-pilot/chats");
    return raw;
  }

  private async ensureFolder(): Promise<string> {
    const target = this.folderPath();
    const parts = target.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(current))) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
    return target;
  }

  async listSessions(): Promise<ChatSessionRecord[]> {
    const folder = this.folderPath();
    if (!(await this.app.vault.adapter.exists(folder))) {
      return [];
    }

    const listed = await this.app.vault.adapter.list(folder);
    const sessions: ChatSessionRecord[] = [];
    for (const filePath of listed.files) {
      if (!filePath.endsWith(".json")) continue;
      try {
        const raw = await this.app.vault.adapter.read(filePath);
        const parsed = JSON.parse(raw) as Partial<ChatSessionRecord>;
        if (parsed && typeof parsed.id === "string" && Array.isArray(parsed.messages)) {
          sessions.push({
            id: parsed.id,
            title: typeof parsed.title === "string" ? parsed.title : "Untitled Chat",
            updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
            messages: parsed.messages
          });
        }
      } catch {
        // Ignore corrupted session files
      }
    }

    return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async saveSession(record: ChatSessionRecord): Promise<void> {
    const folder = await this.ensureFolder();
    const filePath = `${folder}/${sanitizeSessionId(record.id)}.json`;
    await this.app.vault.adapter.write(filePath, JSON.stringify(record));
  }

  async deleteSession(id: string): Promise<void> {
    const folder = this.folderPath();
    const filePath = `${folder}/${sanitizeSessionId(id)}.json`;
    if (await this.app.vault.adapter.exists(filePath)) {
      await this.app.vault.adapter.remove(filePath);
    }
  }
}
