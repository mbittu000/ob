import type { App } from "obsidian";
import type { ToolDefinition } from "../llm/types";

export interface ToolContext {
  app: App;
  defaultTemplateFolder: string;
  autoApproveEdits?: boolean;
  requestDiffApproval?: (filePath: string, originalContent: string, newContent: string) => Promise<boolean>;
}

export interface RegisteredTool {
  definition: ToolDefinition;
  requiresApproval: boolean;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  register(tool: RegisteredTool): void {
    this.tools.set(tool.definition.name, tool);
  }

  registerAll(tools: RegisteredTool[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  getDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map((t) => t.definition);
  }
}
