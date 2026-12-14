import { buildAnthropicRequest } from "./adapters/anthropicAdapter";
import { buildGeminiRequest } from "./adapters/geminiAdapter";
import { buildOpenAiRequest, normalizeBaseUrl } from "./adapters/openaiAdapter";
import type { ChatMessage, HttpRequest, LlmResponse, ProviderProfile, StreamCallbacks, ToolCall, ToolDefinition } from "./types";

export function parseOpenAiSseLines(lines: string[]): { content: string; toolCalls: ToolCall[] } {
  let content = "";
  const tcMap = new Map<number, { id: string; name: string; args: string }>();

  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") continue;

    try {
      const parsed = JSON.parse(dataStr) as {
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      const delta = parsed.choices?.[0]?.delta;
      if (delta?.content) content += delta.content;
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const cur = tcMap.get(idx) ?? { id: tc.id || `call_${idx}`, name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          tcMap.set(idx, cur);
        }
      }
    } catch {
      // Ignore partial/malformed SSE chunk
    }
  }

  const toolCalls: ToolCall[] = Array.from(tcMap.values()).map((tc) => {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(tc.args || "{}") as Record<string, unknown>;
    } catch {
      args = { _raw: tc.args };
    }
    return { id: tc.id, name: tc.name || "unknown_tool", arguments: args };
  });

  return { content, toolCalls };
}

export function buildStreamRequest(
  profile: ProviderProfile,
  messages: ChatMessage[],
  tools: ToolDefinition[]
): HttpRequest {
  if (profile.apiStyle === "openai") {
    const req = buildOpenAiRequest(profile, messages, tools);
    const body = JSON.parse(req.body) as Record<string, unknown>;
    body.stream = true;
    return { ...req, body: JSON.stringify(body) };
  }

  if (profile.apiStyle === "gemini") {
    const req = buildGeminiRequest(profile, messages, tools);
    const base = normalizeBaseUrl(profile.baseUrl);
    const modelPath = profile.model.startsWith("models/") ? profile.model : `models/${profile.model}`;
    return {
      ...req,
      url: `${base}/${modelPath}:streamGenerateContent?alt=sse`
    };
  }

  const req = buildAnthropicRequest(profile, messages, tools);
  const body = JSON.parse(req.body) as Record<string, unknown>;
  body.stream = true;
  return { ...req, body: JSON.stringify(body) };
}

export async function executeSseFetch(
  profile: ProviderProfile,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  callbacks?: StreamCallbacks
): Promise<LlmResponse> {
  const req = buildStreamRequest(profile, messages, tools);
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    signal: callbacks?.signal
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${errText || res.statusText}`);
  }

  if (!res.body) {
    throw new Error("Streaming response body is empty.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  // Accumulators
  let fullContent = "";
  const openAiTc = new Map<number, { id: string; name: string; args: string }>();
  const geminiTc: ToolCall[] = [];
  const anthropicBlocks = new Map<number, { type: string; id?: string; name?: string; json?: string }>();

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") return;

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    if (data.error && typeof data.error === "object") {
      const errObj = data.error as { message?: string; code?: number | string };
      throw new Error(errObj.message || `Stream error (${errObj.code ?? "unknown"})`);
    }

    if (profile.apiStyle === "openai") {
      const choices = data.choices as Array<{
        delta?: {
          content?: string;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }> | undefined;
      const delta = choices?.[0]?.delta;
      if (delta?.content) {
        fullContent += delta.content;
        callbacks?.onTextDelta?.(delta.content);
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const cur = openAiTc.get(idx) ?? { id: tc.id || `call_${Date.now()}_${idx}`, name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          openAiTc.set(idx, cur);
        }
      }
      return;
    }

    if (profile.apiStyle === "gemini") {
      const candidates = data.candidates as Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name?: string; args?: Record<string, unknown> };
          }>;
        };
      }> | undefined;
      const parts = candidates?.[0]?.content?.parts ?? [];
      for (const p of parts) {
        if (typeof p.text === "string" && p.text.length > 0) {
          fullContent += p.text;
          callbacks?.onTextDelta?.(p.text);
        }
        if (p.functionCall) {
          geminiTc.push({
            id: `gemini_call_${Date.now()}_${geminiTc.length}`,
            name: p.functionCall.name || "unknown_tool",
            arguments: p.functionCall.args ?? {}
          });
        }
      }
      return;
    }

    if (profile.apiStyle === "anthropic") {
      const type = data.type as string | undefined;
      const index = (data.index as number | undefined) ?? 0;
      if (type === "content_block_start") {
        const block = data.content_block as { type?: string; id?: string; name?: string } | undefined;
        if (block?.type === "tool_use") {
          anthropicBlocks.set(index, { type: "tool_use", id: block.id, name: block.name, json: "" });
        }
      } else if (type === "content_block_delta") {
        const delta = data.delta as { type?: string; text?: string; partial_json?: string } | undefined;
        if (delta?.type === "text_delta" && delta.text) {
          fullContent += delta.text;
          callbacks?.onTextDelta?.(delta.text);
        } else if (delta?.type === "input_json_delta" && delta.partial_json) {
          const b = anthropicBlocks.get(index);
          if (b) b.json = (b.json ?? "") + delta.partial_json;
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      processLine(line);
    }
  }
  if (buffer.trim()) {
    processLine(buffer);
  }

  if (profile.apiStyle === "openai") {
    const toolCalls: ToolCall[] = Array.from(openAiTc.values()).map((tc) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.args || "{}") as Record<string, unknown>;
      } catch {
        args = { _raw: tc.args };
      }
      return { id: tc.id, name: tc.name || "unknown_tool", arguments: args };
    });
    return { content: fullContent, toolCalls };
  }

  if (profile.apiStyle === "gemini") {
    return { content: fullContent, toolCalls: geminiTc };
  }

  const toolCalls: ToolCall[] = Array.from(anthropicBlocks.values())
    .filter((b) => b.type === "tool_use")
    .map((b, i) => {
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(b.json || "{}") as Record<string, unknown>;
      } catch {
        input = { _raw: b.json };
      }
      return { id: b.id || `ant_${Date.now()}_${i}`, name: b.name || "unknown_tool", arguments: input };
    });

  return { content: fullContent, toolCalls };
}
