import { TFile, normalizePath } from "obsidian";
import type { RegisteredTool } from "../agent/toolRegistry";

export interface ParsedTask {
  line: number;
  completed: boolean;
  text: string;
}

export function parseMarkdownTasks(content: string): ParsedTask[] {
  const lines = content.split("\n");
  const tasks: ParsedTask[] = [];
  const taskRegex = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;

  lines.forEach((lineText, idx) => {
    const match = lineText.match(taskRegex);
    if (match) {
      tasks.push({
        line: idx + 1,
        completed: match[1].toLowerCase() === "x",
        text: match[2].trim()
      });
    }
  });
  return tasks;
}

export function toggleMarkdownTaskLine(content: string, lineNumber: number): string {
  const lines = content.split("\n");
  const index = lineNumber - 1;
  if (index < 0 || index >= lines.length) {
    throw new Error(`Line ${lineNumber} is out of range (1..${lines.length}).`);
  }

  const line = lines[index];
  if (/^\s*[-*]\s+\[ \]/.test(line)) {
    lines[index] = line.replace("[ ]", "[x]");
  } else if (/^\s*[-*]\s+\[[xX]\]/.test(line)) {
    lines[index] = line.replace(/\[[xX]\]/, "[ ]");
  } else {
    throw new Error(`Line ${lineNumber} is not a Markdown checkbox task.`);
  }
  return lines.join("\n");
}

export interface CanvasNode {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
  color?: string;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  label?: string;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export function parseCanvasJson(raw: string): CanvasData {
  if (!raw.trim()) return { nodes: [], edges: [] };
  const parsed = JSON.parse(raw) as Partial<CanvasData>;
  return {
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    edges: Array.isArray(parsed.edges) ? parsed.edges : []
  };
}

interface ObsidianInternalApi {
  plugins?: {
    manifests?: Record<string, { id: string; name: string; version: string }>;
    enabledPlugins?: Set<string>;
    plugins?: Record<string, {
      api?: {
        query?: (dql: string) => Promise<{ successful: boolean; value?: unknown; error?: string }>;
        executeChoice?: (choiceName: string) => Promise<void>;
      };
    }>;
  };
  commands?: {
    listCommands?: () => Array<{ id: string; name: string }>;
    executeCommandById?: (id: string) => boolean;
  };
}

export function createPluginBridgeTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: "list_installed_plugins",
        description: "List enabled Obsidian community plugins so the agent knows which integrations (Dataview, Templater, Tasks, QuickAdd, Kanban, Excalidraw, etc.) are active.",
        parameters: { type: "object", properties: {} }
      },
      requiresApproval: false,
      execute: async (_args, { app }) => {
        const internal = app as unknown as ObsidianInternalApi;
        const manifests = internal.plugins?.manifests ?? {};
        const enabled = internal.plugins?.enabledPlugins ?? new Set<string>();
        const active = Object.values(manifests)
          .filter((m) => enabled.has(m.id))
          .map((m) => ({ id: m.id, name: m.name, version: m.version }));

        return { count: active.length, plugins: active };
      }
    },
    {
      definition: {
        name: "list_commands",
        description: "Search Obsidian Command Palette commands from core and any installed plugin (QuickAdd, Excalidraw, Kanban, Tasks, etc.).",
        parameters: {
          type: "object",
          properties: {
            filter: { type: "string", description: "Optional substring to filter command IDs or names." },
            limit: { type: "number", description: "Max commands to return (default 50)." }
          }
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const internal = app as unknown as ObsidianInternalApi;
        const all = internal.commands?.listCommands?.() ?? [];
        const filter = typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
        const limit = typeof args.limit === "number" && args.limit > 0 ? args.limit : 50;

        const filtered = all
          .filter((c) => !filter || c.id.toLowerCase().includes(filter) || c.name.toLowerCase().includes(filter))
          .slice(0, limit);

        return { count: filtered.length, commands: filtered };
      }
    },
    {
      definition: {
        name: "execute_command",
        description: "Execute any Obsidian or plugin command by its command ID (discovered via list_commands).",
        parameters: {
          type: "object",
          properties: {
            commandId: { type: "string", description: "Exact command ID to execute." }
          },
          required: ["commandId"]
        }
      },
      requiresApproval: true,
      execute: async (args, { app }) => {
        const commandId = String(args.commandId ?? "").trim();
        const internal = app as unknown as ObsidianInternalApi;
        const ok = internal.commands?.executeCommandById?.(commandId);
        if (!ok) {
          throw new Error(`Command failed or not found: ${commandId}`);
        }
        return { status: "executed", commandId };
      }
    },
    {
      definition: {
        name: "query_dataview",
        description: "Run a live Dataview DQL query (LIST, TABLE, TASK) if the Dataview plugin is installed and enabled.",
        parameters: {
          type: "object",
          properties: {
            dql: { type: "string", description: "Dataview Query Language string, e.g. 'TABLE status FROM #project'." }
          },
          required: ["dql"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const dql = String(args.dql ?? "").trim();
        const internal = app as unknown as ObsidianInternalApi;
        const dvApi = internal.plugins?.plugins?.dataview?.api;
        if (!dvApi?.query) {
          throw new Error("Dataview plugin is not installed or its API is unavailable.");
        }
        const res = await dvApi.query(dql);
        if (!res.successful) {
          throw new Error(`Dataview query error: ${res.error ?? "Unknown error"}`);
        }
        return { successful: true, value: res.value };
      }
    },
    {
      definition: {
        name: "run_quickadd",
        description: "Trigger a QuickAdd choice by name if the QuickAdd plugin is installed.",
        parameters: {
          type: "object",
          properties: {
            choiceName: { type: "string", description: "Exact name of the QuickAdd choice to run." }
          },
          required: ["choiceName"]
        }
      },
      requiresApproval: true,
      execute: async (args, { app }) => {
        const choiceName = String(args.choiceName ?? "").trim();
        const internal = app as unknown as ObsidianInternalApi;
        const qaApi = internal.plugins?.plugins?.quickadd?.api;
        if (!qaApi?.executeChoice) {
          throw new Error("QuickAdd plugin is not installed or its API is unavailable.");
        }
        await qaApi.executeChoice(choiceName);
        return { status: "quickadd_executed", choiceName };
      }
    },
    {
      definition: {
        name: "manage_tasks",
        description: "List, add, or toggle Markdown tasks (- [ ] / - [x]) in a note (compatible with Tasks & Kanban).",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "Action: 'list', 'add', or 'toggle'.", enum: ["list", "add", "toggle"] },
            path: { type: "string", description: "Vault-relative path to the note." },
            taskText: { type: "string", description: "Task text to add when action='add' (without '- [ ]')." },
            lineNumber: { type: "number", description: "1-based line number to toggle when action='toggle'." }
          },
          required: ["action", "path"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const path = normalizePath(String(args.path));
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${path}`);

        const content = await app.vault.read(file);
        const action = String(args.action);

        if (action === "list") {
          return { path, tasks: parseMarkdownTasks(content) };
        }
        if (action === "add") {
          const taskText = String(args.taskText ?? "").trim();
          if (!taskText) throw new Error("taskText is required for action='add'.");
          const updated = content.endsWith("\n") || content.length === 0
            ? `${content}- [ ] ${taskText}\n`
            : `${content}\n- [ ] ${taskText}\n`;
          await app.vault.modify(file, updated);
          return { status: "task_added", path, taskText };
        }
        if (action === "toggle") {
          const lineNumber = Number(args.lineNumber);
          const updated = toggleMarkdownTaskLine(content, lineNumber);
          await app.vault.modify(file, updated);
          return { status: "task_toggled", path, lineNumber };
        }
        throw new Error(`Unsupported task action: ${action}`);
      }
    },
    {
      definition: {
        name: "canvas_tool",
        description: "Read, create, or add nodes/edges to an Obsidian .canvas file (JSON Canvas format).",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "'read', 'create', or 'add_nodes'.", enum: ["read", "create", "add_nodes"] },
            path: { type: "string", description: "Path ending in .canvas (e.g. 'Boards/Roadmap.canvas')." },
            nodes: { type: "array", description: "Array of canvas node objects.", items: { type: "object" } },
            edges: { type: "array", description: "Array of canvas edge objects.", items: { type: "object" } }
          },
          required: ["action", "path"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const rawPath = normalizePath(String(args.path));
        const path = rawPath.endsWith(".canvas") ? rawPath : `${rawPath}.canvas`;
        const action = String(args.action);

        if (action === "read") {
          const file = app.vault.getAbstractFileByPath(path);
          if (!(file instanceof TFile)) throw new Error(`Canvas not found: ${path}`);
          return parseCanvasJson(await app.vault.read(file));
        }

        const newNodes = Array.isArray(args.nodes) ? (args.nodes as CanvasNode[]) : [];
        const newEdges = Array.isArray(args.edges) ? (args.edges as CanvasEdge[]) : [];

        if (action === "create") {
          const data: CanvasData = { nodes: newNodes, edges: newEdges };
          const existing = app.vault.getAbstractFileByPath(path);
          const json = JSON.stringify(data, null, 2);
          if (existing instanceof TFile) {
            await app.vault.modify(existing, json);
          } else {
            await app.vault.create(path, json);
          }
          return { status: "canvas_saved", path, nodeCount: data.nodes.length };
        }

        if (action === "add_nodes") {
          const existing = app.vault.getAbstractFileByPath(path);
          if (!(existing instanceof TFile)) throw new Error(`Canvas not found: ${path}`);
          const data = parseCanvasJson(await app.vault.read(existing));
          data.nodes.push(...newNodes);
          data.edges.push(...newEdges);
          await app.vault.modify(existing, JSON.stringify(data, null, 2));
          return { status: "canvas_updated", path, nodeCount: data.nodes.length, edgeCount: data.edges.length };
        }

        throw new Error(`Unsupported canvas action: ${action}`);
      }
    }
  ];
}
