import assert from "node:assert/strict";
import test from "node:test";
import { AgentLoop, shouldRequireApproval } from "../src/agent/agentLoop";
import { ToolRegistry } from "../src/agent/toolRegistry";
import { LlmClient } from "../src/llm/client";
import type { ProviderProfile } from "../src/llm/types";
import { BUILTIN_PROMPTS, filterPromptCommands } from "../src/prompts/promptCommands";
import { DEFAULT_SETTINGS, listAllModelChoices, resolveActiveProfile } from "../src/settings";
import { groupSkillPaths, parseSkillSource } from "../src/skills/skillInstaller";
import {
  extractMentionedSkillSlugs,
  formatSelectedSkillsPrompt,
  parseSkillMarkdown
} from "../src/skills/skillsStore";
import { formatToolActivity } from "../src/ui/chat/MessageListView";
import {
  HiddenChatHistoryStore,
  deriveChatTitle,
  formatChatAsMarkdown,
  sanitizeSessionId
} from "../src/storage/chatHistoryStore";
import { parseCanvasJson, parseMarkdownTasks, toggleMarkdownTaskLine } from "../src/tools/pluginBridgeTools";
import { applyCoreTemplateVariables } from "../src/tools/templateTools";
import { applyNoteEdit } from "../src/tools/vaultTools";

test("applyNoteEdit handles append, prepend, replace, and patch", () => {
  assert.equal(applyNoteEdit("Hello", "append", "World"), "Hello\nWorld");
  assert.equal(applyNoteEdit("World", "prepend", "Hello"), "Hello\nWorld");
  assert.equal(applyNoteEdit("Old", "replace", "New"), "New");
  assert.equal(applyNoteEdit("A B C", "patch", "X", "B"), "A X C");
  assert.throws(() => applyNoteEdit("A B C", "patch", "X", "Z"), /Target snippet not found/);
});

test("applyCoreTemplateVariables substitutes date, time, and title", () => {
  const fixedDate = new Date(2026, 11, 7, 9, 5);
  const rendered = applyCoreTemplateVariables("# {{title}}\nDate: {{date}} {{time}}", "Daily Note", fixedDate);
  assert.equal(rendered, "# Daily Note\nDate: 2026-12-07 09:05");
});

test("parseMarkdownTasks and toggleMarkdownTaskLine work for Tasks/Kanban markdown", () => {
  const md = "# Tasks\n- [ ] Buy milk\n- [x] Write code\n";
  const tasks = parseMarkdownTasks(md);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks[0], { line: 2, completed: false, text: "Buy milk" });
  assert.deepEqual(tasks[1], { line: 3, completed: true, text: "Write code" });

  const toggled = toggleMarkdownTaskLine(md, 2);
  assert.ok(toggled.includes("- [x] Buy milk"));
});

test("parseCanvasJson parses empty and valid JSON Canvas data", () => {
  assert.deepEqual(parseCanvasJson(""), { nodes: [], edges: [] });
  const parsed = parseCanvasJson('{"nodes":[{"id":"1","type":"text","x":0,"y":0,"width":100,"height":50}],"edges":[]}');
  assert.equal(parsed.nodes.length, 1);
  assert.equal(parsed.nodes[0].id, "1");
});

test("shouldRequireApproval respects autoApprove settings", () => {
  assert.equal(shouldRequireApproval("read_note", false, false, false), false);
  assert.equal(shouldRequireApproval("delete_note", true, false, false), true);
  assert.equal(shouldRequireApproval("delete_note", true, true, false), false);
  assert.equal(shouldRequireApproval("execute_command", true, true, false), true);
  assert.equal(shouldRequireApproval("execute_command", true, false, true), false);
});

test("promptCommands, chatHistoryStore, and settings helpers work cleanly", async () => {
  const filtered = filterPromptCommands(BUILTIN_PROMPTS, "sum");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].trigger, "summarize");

  const title = deriveChatTitle([{ id: "1", role: "user", content: "Organize my project notes" }]);
  assert.equal(title, "Organize my project notes");

  const md = formatChatAsMarkdown({
    id: "c1",
    title,
    updatedAt: Date.UTC(2026, 11, 7),
    messages: [{ id: "1", role: "user", content: "Hi" }]
  });
  assert.ok(md.includes("# Organize my project notes"));
  assert.ok(md.includes("## User"));

  const choices = listAllModelChoices(DEFAULT_SETTINGS);
  assert.equal(choices.length, 0);
  assert.equal(DEFAULT_SETTINGS.openOnStartup, false);
  assert.equal(resolveActiveProfile(DEFAULT_SETTINGS), null);

  const skill = parseSkillMarkdown(
    ".obsidian-pilot/skills/daily.md",
    "---\nname: Daily Helper\ndescription: Organize daily notes\n---\nAlways use YYYY-MM-DD headings."
  );
  assert.equal(skill.slug, "daily-helper");
  assert.equal(skill.description, "Organize daily notes");
  assert.equal(skill.content, "Always use YYYY-MM-DD headings.");

  // Zero skills included when none mentioned; only #mentioned skills included
  const noneSelected = await formatSelectedSkillsPrompt([skill], extractMentionedSkillSlugs("Hello"));
  assert.equal(noneSelected.prompt, "");
  assert.equal(noneSelected.matched.length, 0);

  const oneSelected = await formatSelectedSkillsPrompt(
    [skill],
    extractMentionedSkillSlugs("Organize today #daily-helper")
  );
  assert.ok(oneSelected.prompt.includes("Skill #daily-helper"));
  assert.equal(oneSelected.matched.length, 1);

  // Remote skill source parsing & grouping
  const gh = parseSkillSource("npx skills add https://github.com/obsidianmd/obsidian-skills");
  assert.deepEqual(gh, {
    kind: "github",
    owner: "obsidianmd",
    repo: "obsidian-skills",
    subPath: undefined,
    skillFilter: undefined
  });
  const npmSrc = parseSkillSource("obsidian-skills");
  assert.equal(npmSrc.kind, "npm");

  const grouped = groupSkillPaths(
    [
      "plugins/obsidian/skills/obsidian-markdown/SKILL.md",
      "plugins/obsidian/skills/obsidian-markdown/references/CALLOUTS.md",
      "README.md"
    ],
    (p) => `https://raw.githubusercontent.com/obsidianmd/obsidian-skills/HEAD/${p}`
  );
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].slug, "obsidian-markdown");
  assert.equal(grouped[0].references.length, 1);

  assert.deepEqual(formatToolActivity("read_note", { path: "Notes/Todo.md" }), {
    category: "read",
    label: "Read Notes/Todo.md"
  });
  assert.deepEqual(formatToolActivity("edit_note", { path: "Notes/Todo.md" }), {
    category: "write",
    label: "Edited Notes/Todo.md"
  });
  assert.deepEqual(formatToolActivity("delete_note", { path: "Old.md" }), {
    category: "delete",
    label: "Trashed Old.md"
  });
});

test("HiddenChatHistoryStore saves, lists, and deletes sessions in dot-folder", async () => {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const mockApp = {
    vault: {
      adapter: {
        exists: async (p: string) => dirs.has(p) || files.has(p),
        mkdir: async (p: string) => {
          dirs.add(p);
        },
        list: async (p: string) => ({
          files: Array.from(files.keys()).filter((k) => k.startsWith(`${p}/`)),
          folders: []
        }),
        read: async (p: string) => files.get(p) ?? "",
        write: async (p: string, data: string) => {
          files.set(p, data);
        },
        remove: async (p: string) => {
          files.delete(p);
        }
      }
    }
  } as never;

  const store = new HiddenChatHistoryStore(mockApp, () => ".obsidian-pilot/chats");
  assert.equal(sanitizeSessionId("chat/1:2"), "chat_1_2");

  await store.saveSession({
    id: "chat_1",
    title: "Hidden chat",
    updatedAt: 1000,
    messages: [{ id: "m1", role: "user", content: "Hello" }]
  });

  assert.ok(files.has(".obsidian-pilot/chats/chat_1.json"));
  const listed = await store.listSessions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, "Hidden chat");

  await store.deleteSession("chat_1");
  assert.equal((await store.listSessions()).length, 0);
});

test("AgentLoop executes multi-step tool calls and handles approval rejection", async () => {
  let callCount = 0;
  const mockLlm = new LlmClient(async () => {
    callCount++;
    if (callCount === 1) {
      return {
        status: 200,
        text: "",
        json: {
          choices: [
            {
              message: {
                content: "",
                tool_calls: [{ id: "c1", function: { name: "delete_note", arguments: '{"path":"A.md"}' } }]
              }
            }
          ]
        }
      };
    }
    return {
      status: 200,
      text: "",
      json: {
        choices: [{ message: { content: "Understood, I did not delete A.md." } }]
      }
    };
  });

  const registry = new ToolRegistry();
  let executed = false;
  registry.register({
    definition: {
      name: "delete_note",
      description: "Delete note",
      parameters: { type: "object", properties: { path: { type: "string", description: "path" } } }
    },
    requiresApproval: true,
    execute: async () => {
      executed = true;
      return { deleted: true };
    }
  });

  const loop = new AgentLoop(mockLlm, registry, {
    app: {} as never,
    defaultTemplateFolder: "Templates"
  });

  const profile: ProviderProfile = {
    id: "test",
    name: "Test",
    apiStyle: "openai",
    baseUrl: "https://example.com/v1",
    apiKey: "sk-test",
    model: "gpt-4o",
    maxTokens: 500,
    temperature: 0
  };

  const events: string[] = [];
  const history = await loop.run({
    profile,
    messages: [{ role: "user", content: "Delete A.md" }],
    maxSteps: 5,
    autoApproveEdits: false,
    autoApproveCommands: false,
    onEvent: (e) => events.push(e.type),
    requestApproval: async () => false
  });

  assert.equal(executed, false);
  assert.ok(events.includes("assistant_message"));
  assert.equal(history[history.length - 1].content, "Understood, I did not delete A.md.");
});
