import assert from "node:assert/strict";
import test from "node:test";
import { buildAnthropicRequest, parseAnthropicResponse } from "../src/llm/adapters/anthropicAdapter";
import { buildGeminiRequest, parseGeminiResponse } from "../src/llm/adapters/geminiAdapter";
import { buildOpenAiRequest, parseOpenAiResponse } from "../src/llm/adapters/openaiAdapter";
import { LlmClient } from "../src/llm/client";
import { parseDiscoveredModels } from "../src/llm/modelDiscovery";
import { parseOpenAiSseLines } from "../src/llm/streaming";
import type { ChatMessage, ProviderProfile, ToolDefinition } from "../src/llm/types";

const sampleTools: ToolDefinition[] = [
  {
    name: "read_note",
    description: "Read a note",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Note path" }
      },
      required: ["path"]
    }
  }
];

const sampleMessages: ChatMessage[] = [
  { role: "system", content: "You are helpful." },
  { role: "user", content: "Read Test.md" }
];

test("OpenAI adapter builds custom baseUrl request and parses tool_calls", () => {
  const profile: ProviderProfile = {
    id: "custom-oai",
    name: "Custom OpenAI",
    apiStyle: "openai",
    baseUrl: "https://custom.example.com/v1/",
    apiKey: "sk-test",
    model: "gpt-4o-mini",
    maxTokens: 1024,
    temperature: 0.2
  };

  const req = buildOpenAiRequest(profile, sampleMessages, sampleTools);
  assert.equal(req.url, "https://custom.example.com/v1/chat/completions");
  assert.equal(req.headers.Authorization, "Bearer sk-test");

  const parsed = parseOpenAiResponse({
    status: 200,
    text: "",
    json: {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: "tc_1", function: { name: "read_note", arguments: "{\"path\":\"Test.md\"}" } }
            ]
          },
          finish_reason: "tool_calls"
        }
      ]
    }
  });

  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].name, "read_note");
  assert.deepEqual(parsed.toolCalls[0].arguments, { path: "Test.md" });
});

test("Gemini adapter builds generateContent request and parses functionCall", () => {
  const profile: ProviderProfile = {
    id: "gem",
    name: "Gemini",
    apiStyle: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "AIzaTest",
    model: "gemini-2.5-flash",
    maxTokens: 2048,
    temperature: 0.3
  };

  const req = buildGeminiRequest(profile, sampleMessages, sampleTools);
  assert.equal(
    req.url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
  );
  assert.equal(req.headers["x-goog-api-key"], "AIzaTest");

  const parsed = parseGeminiResponse({
    status: 200,
    text: "",
    json: {
      candidates: [
        {
          content: {
            parts: [{ functionCall: { name: "read_note", args: { path: "Test.md" } } }]
          }
        }
      ]
    }
  });

  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].name, "read_note");
  assert.deepEqual(parsed.toolCalls[0].arguments, { path: "Test.md" });
});

test("Anthropic adapter builds messages request and parses tool_use", () => {
  const profile: ProviderProfile = {
    id: "ant",
    name: "Claude",
    apiStyle: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "sk-ant",
    model: "claude-sonnet-4-20250514",
    maxTokens: 2048,
    temperature: 0.3
  };

  const req = buildAnthropicRequest(profile, sampleMessages, sampleTools);
  assert.equal(req.url, "https://api.anthropic.com/v1/messages");
  assert.equal(req.headers["x-api-key"], "sk-ant");

  const parsed = parseAnthropicResponse({
    status: 200,
    text: "",
    json: {
      content: [
        { type: "text", text: "Let me read that." },
        { type: "tool_use", id: "toolu_1", name: "read_note", input: { path: "Test.md" } }
      ]
    }
  });

  assert.equal(parsed.content, "Let me read that.");
  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].id, "toolu_1");
});

test("LlmClient dispatches and throws on missing baseUrl", async () => {
  const client = new LlmClient(async () => ({ status: 200, text: "", json: {} }));
  await assert.rejects(
    () =>
      client.complete(
        {
          id: "bad",
          name: "Bad",
          apiStyle: "openai",
          baseUrl: "",
          apiKey: "",
          model: "gpt-4o",
          maxTokens: 100,
          temperature: 0
        },
        sampleMessages,
        []
      ),
    /missing a Base URL/
  );
});

test("parseOpenAiSseLines reconstructs streamed text and tool calls", () => {
  const res = parseOpenAiSseLines([
    'data: {"choices":[{"delta":{"content":"Hello "}}]}',
    'data: {"choices":[{"delta":{"content":"world"}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_note","arguments":"{\\"path\\":"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"A.md\\"}"}}]}}]}',
    "data: [DONE]"
  ]);
  assert.equal(res.content, "Hello world");
  assert.equal(res.toolCalls.length, 1);
  assert.equal(res.toolCalls[0].name, "read_note");
  assert.deepEqual(res.toolCalls[0].arguments, { path: "A.md" });
});

test("parseDiscoveredModels handles openai, gemini, and anthropic formats", () => {
  const oai = parseDiscoveredModels("openai", {
    data: [{ id: "google/gemma-4-31b-it:free" }, { id: "scaledown/toolcall:free" }]
  });
  assert.equal(oai.length, 2);
  assert.equal(oai[0].id, "google/gemma-4-31b-it:free");

  const gem = parseDiscoveredModels("gemini", {
    models: [{ name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash" }]
  });
  assert.equal(gem[0].id, "gemini-2.5-flash");
  assert.equal(gem[0].name, "Gemini 2.5 Flash");

  const ant = parseDiscoveredModels("anthropic", {
    data: [{ id: "claude-sonnet-4-20250514", display_name: "Claude Sonnet 4" }]
  });
  assert.equal(ant[0].id, "claude-sonnet-4-20250514");
});

test("LlmClient retries once on transient 429 and succeeds", async () => {
  let calls = 0;
  const client = new LlmClient(async () => {
    calls++;
    if (calls === 1) {
      return { status: 429, text: "Rate limited", json: { error: { message: "Rate limited" } } };
    }
    return {
      status: 200,
      text: "",
      json: { choices: [{ message: { content: "OK" } }] }
    };
  });

  const res = await client.complete(
    {
      id: "kilo",
      name: "Kilo",
      apiStyle: "openai",
      baseUrl: "https://ai-gateway.kilo.ai/api/v1",
      apiKey: "test",
      model: "kilo-auto/free",
      maxTokens: 100,
      temperature: 0,
      useStreaming: false
    },
    sampleMessages,
    []
  );
  assert.equal(calls, 2);
  assert.equal(res.content, "OK");
});
