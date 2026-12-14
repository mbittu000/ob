import { buildAnthropicRequest, parseAnthropicResponse } from "./adapters/anthropicAdapter";
import { buildGeminiRequest, parseGeminiResponse } from "./adapters/geminiAdapter";
import { buildOpenAiRequest, parseOpenAiResponse } from "./adapters/openaiAdapter";
import { executeSseFetch } from "./streaming";
import type { ChatMessage, HttpTransport, LlmResponse, ProviderProfile, StreamCallbacks, ToolDefinition } from "./types";

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|502|503|504)\b/.test(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LlmClient {
  private readonly transport: HttpTransport;

  constructor(transport: HttpTransport) {
    this.transport = transport;
  }

  async complete(
    profile: ProviderProfile,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    streamCallbacks?: StreamCallbacks
  ): Promise<LlmResponse> {
    if (!profile.baseUrl.trim()) {
      throw new Error(`Provider "${profile.name}" is missing a Base URL.`);
    }
    if (!profile.model.trim()) {
      throw new Error(`Provider "${profile.name}" is missing a Model name.`);
    }

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.executeOnce(profile, messages, tools, streamCallbacks);
      } catch (err) {
        lastError = err;
        if (streamCallbacks?.signal?.aborted || attempt === 1 || !isTransientError(err)) {
          throw err;
        }
        await sleep(800);
      }
    }
    throw lastError;
  }

  private async executeOnce(
    profile: ProviderProfile,
    messages: ChatMessage[],
    tools: ToolDefinition[],
    streamCallbacks?: StreamCallbacks
  ): Promise<LlmResponse> {
    if (profile.useStreaming && streamCallbacks?.onTextDelta && typeof fetch === "function") {
      try {
        return await executeSseFetch(profile, messages, tools, streamCallbacks);
      } catch (err) {
        if (streamCallbacks.signal?.aborted) {
          throw err;
        }
        // Fallback to Obsidian requestUrl if browser fetch hits CORS or network restriction
      }
    }

    let response: LlmResponse;
    switch (profile.apiStyle) {
      case "openai": {
        const req = buildOpenAiRequest(profile, messages, tools);
        const res = await this.transport(req);
        response = parseOpenAiResponse(res);
        break;
      }
      case "gemini": {
        const req = buildGeminiRequest(profile, messages, tools);
        const res = await this.transport(req);
        response = parseGeminiResponse(res);
        break;
      }
      case "anthropic": {
        const req = buildAnthropicRequest(profile, messages, tools);
        const res = await this.transport(req);
        response = parseAnthropicResponse(res);
        break;
      }
      default: {
        const exhaustive: never = profile.apiStyle;
        throw new Error(`Unsupported API style: ${String(exhaustive)}`);
      }
    }

    if (response.content && streamCallbacks?.onTextDelta) {
      streamCallbacks.onTextDelta(response.content);
    }
    return response;
  }
}
