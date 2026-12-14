export type ApiStyle = "openai" | "gemini" | "anthropic";

export interface ProviderProfile {
  id: string;
  name: string;
  apiStyle: ApiStyle;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  temperature: number;
  useStreaming?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  apiStyle: ApiStyle;
  baseUrl: string;
  apiKey: string;
  models: string[];
  useStreaming: boolean;
  maxTokens: number;
  temperature: number;
  verified?: boolean;
}

export interface ToolParameterSchema {
  type: "object";
  properties: Record<
    string,
    {
      type: string;
      description: string;
      enum?: string[];
      items?: Record<string, unknown>;
    }
  >;
  required?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | {
      role: "system";
      content: string;
    }
  | {
      role: "user";
      content: string;
    }
  | {
      role: "assistant";
      content: string;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId: string;
      toolName: string;
      content: string;
    };

export interface LlmResponse {
  content: string;
  toolCalls: ToolCall[];
  finishReason?: string;
}

export interface StreamCallbacks {
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export interface HttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  status: number;
  text: string;
  json: unknown;
}

export type HttpTransport = (req: HttpRequest) => Promise<HttpResponse>;
