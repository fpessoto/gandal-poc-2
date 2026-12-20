import { LlmError } from "../errors.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "./types.js";

interface ChatCompletionsResponse {
  choices?: Array<{
    message?: { content?: string | Array<{ type?: string; text?: string }> };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string };
  model?: string;
}

export class OpenAiCompatibleAdapter implements LlmAdapter {
  readonly provider = "openai-compatible";
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    options: {
      baseUrl: string;
      apiKey: string;
      model: string;
      fetchImpl?: typeof fetch;
    },
  ) {
    if (!options.baseUrl) {
      throw new LlmError("LLM_BASE_URL is required for the openai-compatible provider.");
    }
    if (!options.apiKey) {
      throw new LlmError("LLM_API_KEY is required for the openai-compatible provider.");
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.defaultModel = options.model;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const url = chatCompletionsUrl(this.baseUrl);
    const model = request.model || this.defaultModel;

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
      }),
      signal: request.signal,
    });

    const payload = (await response.json()) as ChatCompletionsResponse;
    if (!response.ok) {
      throw new LlmError(
        `OpenAI-compatible request failed (${response.status}): ${payload.error?.message ?? response.statusText}`,
      );
    }

    const text = normalizeContent(payload.choices?.[0]?.message?.content);
    if (!text) {
      throw new LlmError("OpenAI-compatible provider returned an empty completion.");
    }

    const inputTokens = payload.usage?.prompt_tokens ?? 0;
    const outputTokens = payload.usage?.completion_tokens ?? 0;

    return {
      text,
      model: payload.model ?? model,
      provider: this.provider,
      latencyMs: Date.now() - started,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: payload.usage?.total_tokens ?? inputTokens + outputTokens,
      },
    };
  }
}

export function chatCompletionsUrl(baseUrl: string): string {
  if (baseUrl.endsWith("/v1")) {
    return `${baseUrl}/chat/completions`;
  }
  if (baseUrl.endsWith("/chat/completions")) {
    return baseUrl;
  }
  return `${baseUrl}/v1/chat/completions`;
}

function normalizeContent(
  content: string | Array<{ type?: string; text?: string }> | undefined,
): string {
  if (!content) {
    return "";
  }
  if (typeof content === "string") {
    return content.trim();
  }
  return content
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}
