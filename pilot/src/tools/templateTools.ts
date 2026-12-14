import { TFile, TFolder, normalizePath } from "obsidian";
import type { RegisteredTool } from "../agent/toolRegistry";

interface InternalAppPlugins {
  plugins?: Record<string, {
    settings?: { templates_folder?: string };
    templater?: {
      create_new_note_from_template?: (
        template: TFile,
        folder?: TFolder | string,
        filename?: string,
        openNewNote?: boolean
      ) => Promise<TFile | undefined>;
    };
  }>;
  internalPlugins?: {
    plugins?: Record<string, { instance?: { options?: { folder?: string } } }>;
  };
}

function resolveTemplatesFolder(app: import("obsidian").App, fallback: string): string {
  const internalApp = app as unknown as InternalAppPlugins;
  const templaterFolder = internalApp.plugins?.["templater-obsidian"]?.settings?.templates_folder;
  if (templaterFolder) return normalizePath(templaterFolder);

  const coreTemplatesFolder = internalApp.internalPlugins?.plugins?.templates?.instance?.options?.folder;
  if (coreTemplatesFolder) return normalizePath(coreTemplatesFolder);

  return normalizePath(fallback || "Templates");
}

export function applyCoreTemplateVariables(templateContent: string, title: string, now = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");

  return templateContent
    .replace(/\{\{date\}\}/gi, `${yyyy}-${mm}-${dd}`)
    .replace(/\{\{time\}\}/gi, `${hh}:${min}`)
    .replace(/\{\{title\}\}/gi, title);
}

export function createTemplateTools(): RegisteredTool[] {
  return [
    {
      definition: {
        name: "list_templates",
        description: "List available note templates from the configured Templater or Core Templates folder.",
        parameters: {
          type: "object",
          properties: {}
        }
      },
      requiresApproval: false,
      execute: async (_args, { app, defaultTemplateFolder }) => {
        const folderPath = resolveTemplatesFolder(app, defaultTemplateFolder);
        const templates = app.vault
          .getMarkdownFiles()
          .filter((f) => f.path.startsWith(`${folderPath}/`))
          .map((f) => ({ name: f.basename, path: f.path }));

        return { templatesFolder: folderPath, count: templates.length, templates };
      }
    },
    {
      definition: {
        name: "create_template",
        description: "Create or update a reusable note template (supports Core {{date}}/{{title}} or Templater <% ... %> syntax).",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Template filename (with or without .md)." },
            content: { type: "string", description: "Template markdown content." }
          },
          required: ["name", "content"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app, defaultTemplateFolder }) => {
        const folderPath = resolveTemplatesFolder(app, defaultTemplateFolder);
        const rawName = String(args.name).trim();
        const fileName = rawName.endsWith(".md") ? rawName : `${rawName}.md`;
        const fullPath = normalizePath(`${folderPath}/${fileName}`);
        const content = String(args.content ?? "");

        const existingFolder = app.vault.getAbstractFileByPath(folderPath);
        if (!existingFolder) {
          await app.vault.createFolder(folderPath);
        }

        const existing = app.vault.getAbstractFileByPath(fullPath);
        if (existing instanceof TFile) {
          await app.vault.modify(existing, content);
          return { status: "template_updated", path: fullPath };
        }
        await app.vault.create(fullPath, content);
        return { status: "template_created", path: fullPath };
      }
    },
    {
      definition: {
        name: "apply_template",
        description: "Create a new note from a template using Templater (if installed) or Core template variable substitution.",
        parameters: {
          type: "object",
          properties: {
            templatePath: { type: "string", description: "Vault path to the template file." },
            targetFolder: { type: "string", description: "Destination folder path (empty string for vault root)." },
            noteTitle: { type: "string", description: "New note title without .md extension." }
          },
          required: ["templatePath", "noteTitle"]
        }
      },
      requiresApproval: false,
      execute: async (args, { app }) => {
        const templatePath = normalizePath(String(args.templatePath));
        const templateFile = app.vault.getAbstractFileByPath(templatePath);
        if (!(templateFile instanceof TFile)) {
          throw new Error(`Template not found: ${templatePath}`);
        }

        const noteTitle = String(args.noteTitle).trim();
        const targetFolder = typeof args.targetFolder === "string" ? normalizePath(args.targetFolder) : "";
        const internalApp = app as unknown as InternalAppPlugins;
        const templaterApi = internalApp.plugins?.["templater-obsidian"]?.templater;

        if (templaterApi?.create_new_note_from_template) {
          const folderObj = targetFolder ? app.vault.getAbstractFileByPath(targetFolder) : app.vault.getRoot();
          const created = await templaterApi.create_new_note_from_template(
            templateFile,
            folderObj instanceof TFolder ? folderObj : targetFolder,
            noteTitle,
            false
          );
          if (created) {
            return { status: "created_via_templater", path: created.path };
          }
        }

        const raw = await app.vault.read(templateFile);
        const rendered = applyCoreTemplateVariables(raw, noteTitle);
        const targetPath = targetFolder ? normalizePath(`${targetFolder}/${noteTitle}.md`) : `${noteTitle}.md`;
        if (targetFolder && !app.vault.getAbstractFileByPath(targetFolder)) {
          await app.vault.createFolder(targetFolder);
        }
        const created = await app.vault.create(targetPath, rendered);
        return { status: "created_via_core_fallback", path: created.path };
      }
    }
  ];
}
