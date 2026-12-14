import type { ChatMessage, HttpRequest, HttpResponse, LlmResponse, ProviderProfile, ToolCall, ToolDefinition } from "../types";

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function buildOpenAiRequest(
  profile: ProviderProfile,
  messages: ChatMessage[],
  tools: ToolDefinition[]
): HttpRequest {
  const formattedMessages = messages.map((msg) => {
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments)
          }
        }))
      };
    }
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: msg.content
      };
    }
    return {
      role: msg.role,
      content: msg.content
    };
  });

  const payload: Record<string, unknown> = {
    model: profile.model,
    messages: formattedMessages,
    temperature: profile.temperature,
    max_tokens: profile.maxTokens
  };

  if (tools.length > 0) {
    payload.tools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    }));
    payload.tool_choice = "auto";
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (profile.apiKey.trim()) {
    headers["Authorization"] = `Bearer ${profile.apiKey.trim()}`;
  }

  return {
    url: `${normalizeBaseUrl(profile.baseUrl)}/chat/completions`,
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  };
}

export function parseOpenAiResponse(response: HttpResponse): LlmResponse {
  const data = response.json as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
      finish_reason?: string;
    }>;
    error?: { message?: string };
  };

  if (response.status >= 400 || data?.error) {
    const msg = data?.error?.message || response.text || `HTTP ${response.status}`;
    throw new Error(`OpenAI-style API error (${response.status}): ${msg}`);
  }

  const choice = data?.choices?.[0];
  const message = choice?.message;
  const toolCalls: ToolCall[] = (message?.tool_calls ?? []).map((tc, index) => {
    let parsedArgs: Record<string, unknown> = {};
    const rawArgs = tc.function?.arguments ?? "{}";
    try {
      parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      parsedArgs = { _raw: rawArgs };
    }
    return {
      id: tc.id || `call_${Date.now()}_${index}`,
      name: tc.function?.name || "unknown_tool",
      arguments: parsedArgs
    };
  });

  return {
    content: message?.content ?? "",
    toolCalls,
    finishReason: choice?.finish_reason
  };
}
