import { langfuseBaseUrl } from "../observability/links.js";

export const EVAL_SCORE_NAMES = [
  "recall",
  "precision",
  "f1",
  "verdict_accuracy",
  "suggestion_safety",
] as const;

export type EvalScoreName = (typeof EVAL_SCORE_NAMES)[number];

export interface LangfuseScorePayload {
  id?: string;
  traceId?: string;
  sessionId?: string;
  name: EvalScoreName | string;
  value: number;
  dataType: "NUMERIC";
  comment?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface ScoreTarget {
  traceId?: string;
  sessionId?: string;
}

export interface EvalScoreValues {
  recall: number;
  precision: number;
  f1: number;
  verdict_accuracy: number;
  suggestion_safety: number;
}

export interface PostScoresResult {
  attempted: boolean;
  posted: boolean;
  status?: number;
  error?: string;
}

export function buildLangfuseScorePayloads(input: {
  target: ScoreTarget;
  scores: EvalScoreValues;
  comment?: string;
  metadata?: Record<string, string | number | boolean>;
  idPrefix?: string;
}): LangfuseScorePayload[] {
  if (!input.target.traceId && !input.target.sessionId) {
    throw new Error("Langfuse scores require a traceId or sessionId.");
  }
  if (input.target.traceId && input.target.sessionId) {
    throw new Error("Langfuse scores must attach to either a trace or a session, not both.");
  }

  return EVAL_SCORE_NAMES.map((name) => {
    const payload: LangfuseScorePayload = {
      name,
      value: input.scores[name],
      dataType: "NUMERIC",
    };
    if (input.idPrefix) {
      payload.id = `${input.idPrefix}-${name}`;
    }
    if (input.target.traceId) {
      payload.traceId = input.target.traceId;
    }
    if (input.target.sessionId) {
      payload.sessionId = input.target.sessionId;
    }
    if (input.comment) {
      payload.comment = input.comment;
    }
    if (input.metadata) {
      payload.metadata = input.metadata;
    }
    return payload;
  });
}

export async function postLangfuseScores(options: {
  payloads: LangfuseScorePayload[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<PostScoresResult> {
  const env = options.env ?? process.env;
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) {
    return { attempted: false, posted: false };
  }
  if (options.payloads.length === 0) {
    return { attempted: false, posted: false };
  }

  const endpoint = `${langfuseBaseUrl(env)}/api/public/scores`;
  const auth = Buffer.from(`${publicKey}:${secretKey}`, "utf8").toString("base64");
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(options.payloads),
    });

    if (!response.ok && response.status !== 202 && response.status !== 207) {
      const detail = await response.text();
      return {
        attempted: true,
        posted: false,
        status: response.status,
        error: detail.slice(0, 500),
      };
    }

    return { attempted: true, posted: true, status: response.status };
  } catch (error) {
    return {
      attempted: true,
      posted: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
