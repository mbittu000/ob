import type { ChatMessage, HttpRequest, HttpResponse, LlmResponse, ProviderProfile, ToolCall, ToolDefinition } from "../types";
import { normalizeBaseUrl } from "./openaiAdapter";

export function buildAnthropicRequest(
  profile: ProviderProfile,
  messages: ChatMessage[],
  tools: ToolDefinition[]
): HttpRequest {
  const systemTexts: string[] = [];
  const formattedMessages: Array<{ role: "user" | "assistant"; content: unknown }> = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim()) {
        systemTexts.push(msg.content);
      }
      continue;
    }

    if (msg.role === "user") {
      formattedMessages.push({
        role: "user",
        content: msg.content
      });
      continue;
    }

    if (msg.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) {
        blocks.push({ type: "text", text: msg.content });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: tc.arguments
          });
        }
      }
      formattedMessages.push({
        role: "assistant",
        content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }]
      });
      continue;
    }

    if (msg.role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: msg.toolCallId,
        content: msg.content
      };
      const last = formattedMessages[formattedMessages.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) {
        (last.content as Array<Record<string, unknown>>).push(block);
      } else {
        formattedMessages.push({
          role: "user",
          content: [block]
        });
      }
    }
  }

  const payload: Record<string, unknown> = {
    model: profile.model,
    max_tokens: profile.maxTokens,
    temperature: profile.temperature,
    messages: formattedMessages
  };

  if (systemTexts.length > 0) {
    payload.system = systemTexts.join("\n\n");
  }

  if (tools.length > 0) {
    payload.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    }));
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": "2023-06-01"
  };
  if (profile.apiKey.trim()) {
    headers["x-api-key"] = profile.apiKey.trim();
  }

  return {
    url: `${normalizeBaseUrl(profile.baseUrl)}/messages`,
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  };
}

export function parseAnthropicResponse(response: HttpResponse): LlmResponse {
  const data = response.json as {
    content?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    stop_reason?: string;
    error?: { message?: string };
  };

  if (response.status >= 400 || data?.error) {
    const msg = data?.error?.message || response.text || `HTTP ${response.status}`;
    throw new Error(`Anthropic-style API error (${response.status}): ${msg}`);
  }

  const blocks = data?.content ?? [];
  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id || `anthropic_call_${Date.now()}`,
        name: block.name || "unknown_tool",
        arguments: block.input ?? {}
      });
    }
  }

  return {
    content: textParts.join("\n"),
    toolCalls,
    finishReason: data?.stop_reason
  };
}
