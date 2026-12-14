import type { ApiStyle, ProviderConfig, ProviderProfile } from "./llm/types";
import type { PromptCommand } from "./prompts/promptCommands";
import { BUILTIN_PROMPTS } from "./prompts/promptCommands";

export interface ProviderPreset {
  id: string;
  name: string;
  apiStyle: ApiStyle;
  baseUrl: string;
  requiresKey: boolean;
  description: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai-compatible",
    name: "OpenAI / Compatible Gateway",
    apiStyle: "openai",
    baseUrl: "https://api.openai.com/v1",
    requiresKey: true,
    description: "OpenAI, Kilo AI Gateway, OpenRouter, Groq, DeepSeek, or custom /v1"
  },
  {
    id: "gemini",
    name: "Google Gemini",
    apiStyle: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresKey: true,
    description: "Google AI Studio Gemini API"
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    apiStyle: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    requiresKey: true,
    description: "Anthropic Messages API"
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    apiStyle: "openai",
    baseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    description: "Local models running on your machine"
  }
];

export type AgentMode = "ask" | "agent";

export interface PilotSettings {
  version: number;
  activeModelKey: string;
  defaultMode: AgentMode;
  providers: ProviderConfig[];
  autoApproveEdits: boolean;
  autoApproveCommands: boolean;
  openOnStartup: boolean;
  defaultTemplateFolder: string;
  chatSaveFolder: string;
  hiddenHistoryFolder: string;
  skillsFolder: string;
  disabledSkillIds: string[];
  maxAgentSteps: number;
  customSystemPrompt: string;
  customPrompts: PromptCommand[];
}

export const DEFAULT_PROVIDERS: ProviderConfig[] = [];

export const DEFAULT_SETTINGS: PilotSettings = {
  version: 3,
  activeModelKey: "",
  defaultMode: "agent",
  providers: DEFAULT_PROVIDERS,
  autoApproveEdits: false,
  autoApproveCommands: false,
  openOnStartup: false,
  defaultTemplateFolder: "Templates",
  chatSaveFolder: "Pilot Chats",
  hiddenHistoryFolder: ".obsidian-pilot/chats",
  skillsFolder: ".obsidian-pilot/skills",
  disabledSkillIds: [],
  maxAgentSteps: 15,
  customSystemPrompt: "",
  customPrompts: BUILTIN_PROMPTS
};

export interface ModelChoice {
  key: string;
  providerId: string;
  providerName: string;
  model: string;
  label: string;
  hasKey: boolean;
}

export function makeModelKey(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

export function listAllModelChoices(settings: PilotSettings): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const p of settings.providers) {
    const hasKey =
      Boolean(p.apiKey.trim()) ||
      p.baseUrl.includes("localhost") ||
      p.baseUrl.includes("127.0.0.1");
    for (const model of p.models) {
      choices.push({
        key: makeModelKey(p.id, model),
        providerId: p.id,
        providerName: p.name,
        model,
        label: `${model} (${p.name})`,
        hasKey
      });
    }
  }
  return choices;
}

export function resolveActiveProfile(settings: PilotSettings, overrideKey?: string): ProviderProfile | null {
  if (settings.providers.length === 0) return null;

  const key = overrideKey || settings.activeModelKey;
  const [providerId, ...modelParts] = key.split("::");
  const modelName = modelParts.join("::");

  const provider = settings.providers.find((p) => p.id === providerId) ?? settings.providers[0];
  if (!provider || provider.models.length === 0) return null;

  const model = modelName && provider.models.includes(modelName) ? modelName : provider.models[0];

  return {
    id: provider.id,
    name: provider.name,
    apiStyle: provider.apiStyle,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model,
    maxTokens: provider.maxTokens,
    temperature: provider.temperature,
    useStreaming: provider.useStreaming
  };
}
