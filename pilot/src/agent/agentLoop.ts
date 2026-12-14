import type { LlmClient } from "../llm/client";
import type { ChatMessage, ProviderProfile, ToolCall } from "../llm/types";
import type { ToolContext, ToolRegistry } from "./toolRegistry";

export type AgentEvent =
  | { type: "thinking"; step: number }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; toolCall: ToolCall; requiresApproval: boolean }
  | { type: "tool_result"; toolCall: ToolCall; result: string; isError: boolean }
  | { type: "assistant_message"; content: string };

export interface AgentRunOptions {
  profile: ProviderProfile;
  messages: ChatMessage[];
  maxSteps: number;
  allowTools?: boolean;
  autoApproveEdits: boolean;
  autoApproveCommands: boolean;
  signal?: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  requestApproval: (toolCall: ToolCall) => Promise<boolean>;
}

const COMMAND_TOOLS = new Set(["execute_command", "run_quickadd"]);
const EDIT_TOOLS = new Set(["delete_note"]);

export function shouldRequireApproval(
  toolName: string,
  toolRequiresApproval: boolean,
  autoApproveEdits: boolean,
  autoApproveCommands: boolean
): boolean {
  if (!toolRequiresApproval) return false;
  if (COMMAND_TOOLS.has(toolName)) return !autoApproveCommands;
  if (EDIT_TOOLS.has(toolName)) return !autoApproveEdits;
  return true;
}

export class AgentLoop {
  private readonly llm: LlmClient;
  private readonly registry: ToolRegistry;
  private readonly ctx: ToolContext;

  constructor(llm: LlmClient, registry: ToolRegistry, ctx: ToolContext) {
    this.llm = llm;
    this.registry = registry;
    this.ctx = ctx;
  }

  async run(options: AgentRunOptions): Promise<ChatMessage[]> {
    const history = [...options.messages];
    const definitions = options.allowTools === false ? [] : this.registry.getDefinitions();

    for (let step = 1; step <= options.maxSteps; step++) {
      if (options.signal?.aborted) {
        throw new Error("Agent run aborted.");
      }

      options.onEvent({ type: "thinking", step });
      const response = await this.llm.complete(options.profile, history, definitions, {
        signal: options.signal,
        onTextDelta: (delta) => options.onEvent({ type: "text_delta", delta })
      });

      history.push({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined
      });

      if (response.toolCalls.length === 0) {
        options.onEvent({ type: "assistant_message", content: response.content });
        return history;
      }

      if (response.content.trim()) {
        options.onEvent({ type: "assistant_message", content: response.content });
      }

      for (const toolCall of response.toolCalls) {
        if (options.signal?.aborted) {
          throw new Error("Agent run aborted.");
        }

        const tool = this.registry.get(toolCall.name);
        if (!tool) {
          const errStr = JSON.stringify({ error: `Unknown tool: ${toolCall.name}` });
          options.onEvent({ type: "tool_result", toolCall, result: errStr, isError: true });
          history.push({
            role: "tool",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            content: errStr
          });
          continue;
        }

        const needsApproval = shouldRequireApproval(
          toolCall.name,
          tool.requiresApproval,
          options.autoApproveEdits,
          options.autoApproveCommands
        );

        options.onEvent({ type: "tool_call", toolCall, requiresApproval: needsApproval });

        if (needsApproval) {
          const approved = await options.requestApproval(toolCall);
          if (!approved) {
            const rejectedStr = JSON.stringify({ rejected: true, message: "User rejected this action." });
            options.onEvent({ type: "tool_result", toolCall, result: rejectedStr, isError: true });
            history.push({
              role: "tool",
              toolCallId: toolCall.id,
              toolName: toolCall.name,
              content: rejectedStr
            });
            continue;
          }
        }

        try {
          const resultObj = await tool.execute(toolCall.arguments, this.ctx);
          const resultStr = JSON.stringify(resultObj);
          options.onEvent({ type: "tool_result", toolCall, result: resultStr, isError: false });
          history.push({
            role: "tool",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            content: resultStr
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          const errStr = JSON.stringify({ error: errMsg });
          options.onEvent({ type: "tool_result", toolCall, result: errStr, isError: true });
          history.push({
            role: "tool",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            content: errStr
          });
        }
      }
    }

    const limitMsg = `Reached max step limit (${options.maxSteps}).`;
    options.onEvent({ type: "assistant_message", content: limitMsg });
    return history;
  }
}
