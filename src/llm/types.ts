import type { ReviewOutput } from "./schema.js";

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LlmRequest {
  system: string;
  user: string;
  model: string;
  signal: AbortSignal;
  jsonSchema?: Record<string, unknown>;
}

export interface LlmResponse {
  text: string;
  usage: LlmUsage;
  model: string;
  provider: string;
  latencyMs: number;
}

export interface LlmAdapter {
  readonly provider: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export interface StageReview {
  stageId: string;
  output: ReviewOutput;
  usage: LlmUsage;
  latencyMs: number;
  rawText: string;
}
