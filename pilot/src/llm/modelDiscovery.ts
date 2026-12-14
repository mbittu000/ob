import { requestUrl } from "obsidian";
import { normalizeBaseUrl } from "./adapters/openaiAdapter";
import type { ApiStyle } from "./types";

export interface DiscoveredModel {
  id: string;
  name: string;
}

export function parseDiscoveredModels(apiStyle: ApiStyle, json: unknown): DiscoveredModel[] {
  if (!json || typeof json !== "object") return [];
  const data = json as Record<string, unknown>;

  if (apiStyle === "gemini") {
    const list = Array.isArray(data.models) ? data.models : [];
    return list
      .map((item) => {
        const obj = item as { name?: string; displayName?: string };
        const rawName = typeof obj.name === "string" ? obj.name : "";
        const id = rawName.replace(/^models\//, "");
        return id ? { id, name: obj.displayName || id } : null;
      })
      .filter((x): x is DiscoveredModel => x !== null);
  }

  // OpenAI & Anthropic both return { data: [{ id, display_name? }] }
  const list = Array.isArray(data.data) ? data.data : [];
  return list
    .map((item) => {
      const obj = item as { id?: string; display_name?: string; name?: string };
      const id = typeof obj.id === "string" ? obj.id : "";
      return id ? { id, name: obj.display_name || obj.name || id } : null;
    })
    .filter((x): x is DiscoveredModel => x !== null);
}

export async function fetchProviderModels(
  apiStyle: ApiStyle,
  baseUrl: string,
  apiKey: string
): Promise<DiscoveredModel[]> {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error("Base URL is required to fetch models.");

  const url = `${base}/models`;
  const headers: Record<string, string> = {};
  const trimmedKey = apiKey.trim();

  if (apiStyle === "openai" && trimmedKey) {
    headers["Authorization"] = `Bearer ${trimmedKey}`;
  } else if (apiStyle === "gemini" && trimmedKey) {
    headers["x-goog-api-key"] = trimmedKey;
  } else if (apiStyle === "anthropic") {
    if (trimmedKey) headers["x-api-key"] = trimmedKey;
    headers["anthropic-version"] = "2023-06-01";
  }

  const res = await requestUrl({
    url,
    method: "GET",
    headers,
    throw: false
  });

  if (res.status >= 400) {
    const msg = (res.json as { error?: { message?: string } } | undefined)?.error?.message || res.text;
    throw new Error(`Failed to fetch models (HTTP ${res.status}): ${msg}`);
  }

  return parseDiscoveredModels(apiStyle, res.json);
}
