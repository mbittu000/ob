export interface PromptCommand {
  id: string;
  trigger: string;
  title: string;
  template: string;
}

export const BUILTIN_PROMPTS: PromptCommand[] = [
  {
    id: "summarize",
    trigger: "summarize",
    title: "Summarize active note",
    template: "Read the active note and provide a concise summary with key takeaways and action items."
  },
  {
    id: "organize",
    trigger: "organize",
    title: "Organize & tag note",
    template: "Inspect the active note, suggest clean YAML frontmatter tags/properties, and organize it into the most fitting folder if needed."
  },
  {
    id: "template",
    trigger: "template",
    title: "Create reusable template",
    template: "Create a clean, reusable Obsidian template for this type of note and save it in my Templates folder."
  },
  {
    id: "tasks",
    trigger: "tasks",
    title: "Review open tasks",
    template: "Find my open tasks in the active note (or across my vault via Dataview) and help me prioritize them."
  }
];

export function filterPromptCommands(commands: PromptCommand[], query: string): PromptCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter(
    (c) => c.trigger.toLowerCase().includes(q) || c.title.toLowerCase().includes(q)
  );
}
