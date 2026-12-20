import { LlmError } from "../errors.js";
import type { LlmProviderName } from "../config/schema.js";
import { GeminiAdapter } from "./gemini.js";
import { MockLlmAdapter } from "./mock.js";
import { OpenAiCompatibleAdapter } from "./openai-compatible.js";
import type { LlmAdapter } from "./types.js";

export interface GatewayOptions {
  provider: LlmProviderName | "mock";
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export function createLlmGateway(options: GatewayOptions): LlmAdapter {
  if (options.dryRun || options.provider === "mock") {
    return new MockLlmAdapter();
  }

  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (options.provider === "gemini") {
    return new GeminiAdapter(env.GEMINI_API_KEY ?? "", fetchImpl);
  }

  if (options.provider === "openai-compatible") {
    return new OpenAiCompatibleAdapter({
      baseUrl: env.LLM_BASE_URL ?? "",
      apiKey: env.LLM_API_KEY ?? "",
      model: env.LLM_MODEL ?? "",
      fetchImpl,
    });
  }

  throw new LlmError(`Unsupported provider: ${String(options.provider)}`);
}
