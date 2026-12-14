import type { ChatMessage, HttpRequest, HttpResponse, LlmResponse, ProviderProfile, ToolCall, ToolDefinition } from "../types";
import { normalizeBaseUrl } from "./openaiAdapter";

export function buildGeminiRequest(
  profile: ProviderProfile,
  messages: ChatMessage[],
  tools: ToolDefinition[]
): HttpRequest {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim()) {
        systemParts.push({ text: msg.content });
      }
      continue;
    }

    if (msg.role === "user") {
      contents.push({
        role: "user",
        parts: [{ text: msg.content }]
      });
      continue;
    }

    if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments
            }
          });
        }
      }
      contents.push({
        role: "model",
        parts: parts.length > 0 ? parts : [{ text: "" }]
      });
      continue;
    }

    if (msg.role === "tool") {
      let parsedResult: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content);
        parsedResult = typeof parsed === "object" && parsed !== null
          ? (parsed as Record<string, unknown>)
          : { result: parsed };
      } catch {
        parsedResult = { result: msg.content };
      }

      const responsePart = {
        functionResponse: {
          name: msg.toolName,
          response: parsedResult
        }
      };

      const last = contents[contents.length - 1];
      if (last && last.role === "user" && last.parts.every((p) => "functionResponse" in p)) {
        last.parts.push(responsePart);
      } else {
        contents.push({
          role: "user",
          parts: [responsePart]
        });
      }
    }
  }

  const payload: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature: profile.temperature,
      maxOutputTokens: profile.maxTokens
    }
  };

  if (systemParts.length > 0) {
    payload.systemInstruction = { parts: systemParts };
  }

  if (tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
      }
    ];
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (profile.apiKey.trim()) {
    headers["x-goog-api-key"] = profile.apiKey.trim();
  }

  const base = normalizeBaseUrl(profile.baseUrl);
  const modelPath = profile.model.startsWith("models/") ? profile.model : `models/${profile.model}`;

  return {
    url: `${base}/${modelPath}:generateContent`,
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  };
}

export function parseGeminiResponse(response: HttpResponse): LlmResponse {
  const data = response.json as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: {
            name?: string;
            args?: Record<string, unknown>;
          };
        }>;
      };
      finishReason?: string;
    }>;
    error?: { message?: string };
  };

  if (response.status >= 400 || data?.error) {
    const msg = data?.error?.message || response.text || `HTTP ${response.status}`;
    throw new Error(`Gemini-style API error (${response.status}): ${msg}`);
  }

  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  parts.forEach((part, index) => {
    if (typeof part.text === "string" && part.text.length > 0) {
      textParts.push(part.text);
    }
    if (part.functionCall) {
      toolCalls.push({
        id: `gemini_call_${Date.now()}_${index}`,
        name: part.functionCall.name || "unknown_tool",
        arguments: part.functionCall.args ?? {}
      });
    }
  });

  return {
    content: textParts.join("\n"),
    toolCalls,
    finishReason: candidate?.finishReason
  };
}
