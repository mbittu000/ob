import { TFile, TFolder, normalizePath } from "obsidian";
import type { RegisteredTool } from "../agent/toolRegistry";

export type EditMode = "replace" | "append" | "prepend" | "patch";

export function applyNoteEdit(
  existing: string,
  mode: EditMode,
  content: string,
  target?: string
): string {
  switch (mode) {
    case "replace":
      return content;
    case "append":
      return existing.endsWith("\n") || existing.length === 0
        ? `${existing}${content}`
        : `${existing}\n${content}`;
    case "prepend":
      return content.endsWith("\n") || existing.length === 0
        ? `${content}${existing}`
        : `${content}\n${existing}`;
    case "patch": {
      if (!target) {
        throw new Error("Patch mode requires a non-empty 'target' string.");
      }
      if (!existing.includes(target)) {
        throw new Error(`Target snippet not found in note: "${target.slice(0, 80)}"`);
      }
      return existing.replace(target, content);
    }
  }
}

async function ensureParentFolder(app: import("obsidian").App, filePath: string): Promise<void> {
  const parts = normalizePath(filePath).split("/");
  parts.pop();
  if (parts.length === 0) return;

  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(current);
    if (!existing) {
      await app.vault.createFolder(current);
    } else if (!(existing instanceof TFolder)) {
      throw new Error(`Path conflict: "${current}" exists and is not a folder.`);
    }
  }
}

function getMarkdownFileOrThrow(app: import("obsidian").App, path: string): TFile {
  const normalized = normalizePath(path);
  const file = app.vault.getAbstractFileByPath(normalized);
  if (!(file instanceof TFile)) {
    throw new Error(`File not found: ${normalized}`);
  }
  return file;
}

export function createVaultTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: "get_file_tree",
        description: "Get a compact list of folders and note paths in the vault to understand vault structure.",
        parameters: {
          type: "object",
          properties: {
            folder: { type: "string", description: "Optional subfolder prefix." },
            limit: { type: "number", description: "Max entries (default 150)." }
          }
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const prefix = typeof args.folder === "string" ? normalizePath(args.folder) : "";
        const limit = typeof args.limit === "number" && args.limit > 0 ? args.limit : 150;
        const paths = app.vault
          .getAllLoadedFiles()
          .filter((f) => !(f instanceof TFolder && (!f.path || f.path === "/")))
          .map((f) => (f instanceof TFolder ? `${f.path}/` : f.path))
          .filter((p) => !prefix || p.startsWith(prefix))
          .sort()
          .slice(0, limit);
        return { count: paths.length, paths };
      }
    },
    {
      definition: {
        name: "get_tags",
        description: "List all tags used across the vault with their occurrence counts.",
        parameters: { type: "object", properties: {} }
      },
      requiresApproval: false,
      execute: async (_args, { app }) => {
        const counts = new Map<string, number>();
        for (const file of app.vault.getMarkdownFiles()) {
          const cache = app.metadataCache.getFileCache(file);
          for (const t of cache?.tags ?? []) {
            counts.set(t.tag, (counts.get(t.tag) ?? 0) + 1);
          }
          const fmTags = cache?.frontmatter?.tags;
          if (Array.isArray(fmTags)) {
            for (const t of fmTags) {
              const norm = `#${String(t).replace(/^#/, "")}`;
              counts.set(norm, (counts.get(norm) ?? 0) + 1);
            }
          }
        }
        const tags = Array.from(counts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([tag, count]) => ({ tag, count }));
        return { count: tags.length, tags };
      }
    },
    {
      definition: {
        name: "list_files",
        description: "List files in the Obsidian vault, optionally filtered by folder prefix and file extension.",
        parameters: {
          type: "object",
          properties: {
            folder: { type: "string", description: "Optional folder path prefix (e.g. 'Projects/Work')." },
            extension: { type: "string", description: "Optional extension filter without dot (e.g. 'md', 'canvas')." },
            limit: { type: "number", description: "Max number of files to return (default 100)." }
          }
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const folder = typeof args.folder === "string" ? normalizePath(args.folder) : "";
        const ext = typeof args.extension === "string" ? args.extension.replace(/^\./, "").toLowerCase() : "";
        const limit = typeof args.limit === "number" && args.limit > 0 ? args.limit : 100;

        const files = app.vault
          .getFiles()
          .filter((f) => (!folder || f.path.startsWith(`${folder}/`) || f.path === folder))
          .filter((f) => (!ext || f.extension.toLowerCase() === ext))
          .slice(0, limit)
          .map((f) => ({
            path: f.path,
            extension: f.extension,
            size: f.stat.size,
            mtime: f.stat.mtime
          }));

        return { count: files.length, files };
      }
    },
    {
      definition: {
        name: "search_vault",
        description: "Search notes by title, path, tags, or content text.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Case-insensitive search text or #tag." },
            limit: { type: "number", description: "Max matching notes to return (default 20)." }
          },
          required: ["query"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const query = String(args.query ?? "").trim().toLowerCase();
        if (!query) throw new Error("Search query cannot be empty.");
        const limit = typeof args.limit === "number" && args.limit > 0 ? args.limit : 20;

        const results: Array<{ path: string; matchType: string; excerpt?: string }> = [];
        for (const file of app.vault.getMarkdownFiles()) {
          if (results.length >= limit) break;

          const cache = app.metadataCache.getFileCache(file);
          const tags = (cache?.tags ?? []).map((t) => t.tag.toLowerCase());
          const fmTags = Array.isArray(cache?.frontmatter?.tags)
            ? cache.frontmatter.tags.map((t: unknown) => `#${String(t).replace(/^#/, "").toLowerCase()}`)
            : [];

          if (file.path.toLowerCase().includes(query)) {
            results.push({ path: file.path, matchType: "path" });
            continue;
          }
          if ([...tags, ...fmTags].some((t) => t.includes(query))) {
            results.push({ path: file.path, matchType: "tag" });
            continue;
          }

          const text = await app.vault.cachedRead(file);
          const idx = text.toLowerCase().indexOf(query);
          if (idx !== -1) {
            const start = Math.max(0, idx - 40);
            const end = Math.min(text.length, idx + query.length + 80);
            results.push({
              path: file.path,
              matchType: "content",
              excerpt: text.slice(start, end).replace(/\n+/g, " ")
            });
          }
        }
        return { count: results.length, results };
      }
    },
    {
      definition: {
        name: "read_note",
        description: "Read a note's full content along with its parsed YAML frontmatter, tags, and links.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Vault-relative path to the note (e.g. 'Daily/2026-12-07.md')." }
          },
          required: ["path"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const file = getMarkdownFileOrThrow(app, String(args.path));
        const content = await app.vault.read(file);
        const cache = app.metadataCache.getFileCache(file);
        return {
          path: file.path,
          content,
          frontmatter: cache?.frontmatter ?? null,
          tags: (cache?.tags ?? []).map((t) => t.tag),
          links: (cache?.links ?? []).map((l) => l.link)
        };
      }
    },
    {
      definition: {
        name: "create_note",
        description: "Create a new note at the specified vault path (automatically creates parent folders).",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Vault-relative path (e.g. 'Notes/Idea.md')." },
            content: { type: "string", description: "Markdown content for the new note." },
            overwrite: { type: "boolean", description: "Whether to overwrite if the file already exists (default false)." }
          },
          required: ["path", "content"]
        }
      },
      requiresApproval: false,
      execute: async (args, ctx) => {
        const { app } = ctx;
        const path = normalizePath(String(args.path));
        const content = String(args.content ?? "");
        const overwrite = Boolean(args.overwrite);

        const existing = app.vault.getAbstractFileByPath(path);
        if (existing instanceof TFile) {
          if (!overwrite) {
            throw new Error(`Note already exists at ${path}. Use edit_note or set overwrite=true.`);
          }
          const oldContent = await app.vault.read(existing);
          if (!ctx.autoApproveEdits && ctx.requestDiffApproval) {
            const accepted = await ctx.requestDiffApproval(path, oldContent, content);
            if (!accepted) return { status: "rejected", path };
          }
          await app.vault.modify(existing, content);
          return { status: "overwritten", path };
        }

        await ensureParentFolder(app, path);
        const created = await app.vault.create(path, content);
        return { status: "created", path: created.path };
      }
    },
    {
      definition: {
        name: "edit_note",
        description: "Edit an existing note using replace, append, prepend, or patch, showing a diff preview for user approval.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Vault-relative path to the note." },
            mode: {
              type: "string",
              description: "Edit mode: 'patch' (replace target), 'append', 'prepend', or 'replace' (full overwrite).",
              enum: ["patch", "append", "prepend", "replace"]
            },
            content: { type: "string", description: "New content to insert or replace with." },
            target: { type: "string", description: "Exact existing text to replace when mode='patch'." }
          },
          required: ["path", "mode", "content"]
        }
      },
      requiresApproval: false,
      execute: async (args, ctx) => {
        const { app } = ctx;
        const file = getMarkdownFileOrThrow(app, String(args.path));
        const mode = String(args.mode) as EditMode;
        const content = String(args.content ?? "");
        const target = typeof args.target === "string" ? args.target : undefined;

        const existing = await app.vault.read(file);
        const updated = applyNoteEdit(existing, mode, content, target);

        if (!ctx.autoApproveEdits && ctx.requestDiffApproval) {
          const accepted = await ctx.requestDiffApproval(file.path, existing, updated);
          if (!accepted) {
            return { status: "rejected", path: file.path, message: "User rejected the proposed diff." };
          }
        }

        await app.vault.modify(file, updated);
        return { status: "updated", path: file.path, mode };
      }
    },
    {
      definition: {
        name: "update_frontmatter",
        description: "Safely add or update YAML frontmatter properties on a note without touching the body.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Vault-relative path to the note." },
            updates: { type: "object", description: "Key-value map of frontmatter properties to set (null deletes a key)." }
          },
          required: ["path", "updates"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const file = getMarkdownFileOrThrow(app, String(args.path));
        const updates = (args.updates ?? {}) as Record<string, unknown>;
        await app.fileManager.processFrontMatter(file, (fm) => {
          for (const [k, v] of Object.entries(updates)) {
            if (v === null) {
              delete fm[k];
            } else {
              fm[k] = v;
            }
          }
        });
        return { status: "frontmatter_updated", path: file.path };
      }
    },
    {
      definition: {
        name: "move_or_rename",
        description: "Move or rename a note/folder and automatically update all Obsidian wikilinks.",
        parameters: {
          type: "object",
          properties: {
            fromPath: { type: "string", description: "Current vault-relative path." },
            toPath: { type: "string", description: "New vault-relative path." }
          },
          required: ["fromPath", "toPath"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const fromPath = normalizePath(String(args.fromPath));
        const toPath = normalizePath(String(args.toPath));
        const item = app.vault.getAbstractFileByPath(fromPath);
        if (!item) throw new Error(`Item not found: ${fromPath}`);

        await ensureParentFolder(app, toPath);
        await app.fileManager.renameFile(item, toPath);
        return { status: "moved", fromPath, toPath };
      }
    },
    {
      definition: {
        name: "delete_note",
        description: "Move a note to the Obsidian trash.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Vault-relative path to trash." }
          },
          required: ["path"]
        }
      },
      requiresApproval: true,
      execute: async (args, { app }) => {
        const file = getMarkdownFileOrThrow(app, String(args.path));
        await app.vault.trash(file, true);
        return { status: "trashed", path: file.path };
      }
    }
  ];
}
