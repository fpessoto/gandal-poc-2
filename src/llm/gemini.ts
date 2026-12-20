import { LlmError } from "../errors.js";
import { fetchWithRetry } from "./retry.js";
import { REVIEW_JSON_SCHEMA } from "./schema.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "./types.js";

interface GeminiPart {
  text?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
  error?: { message?: string };
}

export class GeminiAdapter implements LlmAdapter {
  readonly provider = "gemini";
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(apiKey: string, fetchImpl: typeof fetch = fetch) {
    if (!apiKey) {
      throw new LlmError("GEMINI_API_KEY is required for the gemini provider.");
    }
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:generateContent`;

    const response = await fetchWithRetry(this.fetchImpl, url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: request.system }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: request.user }],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: request.jsonSchema ?? REVIEW_JSON_SCHEMA,
        },
      }),
      signal: request.signal,
    });

    const payload = (await response.json()) as GeminiResponse;
    if (!response.ok) {
      throw new LlmError(
        `Gemini request failed (${response.status}): ${payload.error?.message ?? response.statusText}`,
      );
    }

    const text = payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("")
      .trim();

    if (!text) {
      throw new LlmError("Gemini returned an empty completion.");
    }

    const inputTokens = payload.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;

    return {
      text,
      model: request.model,
      provider: this.provider,
      latencyMs: Date.now() - started,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: payload.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens,
      },
    };
  }
}
