import {
  daysAgoIso,
  listLangfuseObservations,
  listLangfuseScores,
  numericScoreValue,
  type LangfuseObservationRecord,
  type LangfuseScoreRecord,
} from "../observability/langfuse-query.js";
import { langfuseBaseUrl, langfuseTraceUrl, resolveLangfuseProjectId } from "../observability/links.js";
import { PR_COMMENT_FEEDBACK_SCORE } from "../feedback/langfuse.js";
import { dryRunImproveObservations, dryRunImproveScores } from "./fixtures.js";
import { skillPathForStage } from "./safety.js";

export interface LowScoreSignal {
  score: LangfuseScoreRecord;
  kind: "feedback" | "eval";
  value: number;
  traceId?: string;
  stage?: string;
  category?: string;
  skillPath?: string;
  observations: LangfuseObservationRecord[];
  traceUrl?: string;
}

export const DEFAULT_AUTO_IMPROVE_MAX_TRACES = 10;

export interface FetchLowScoresOptions {
  dryRun?: boolean;
  lookbackDays?: number;
  maxTraces?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  minRequestIntervalMs?: number;
}

export async function fetchLowScoringSignals(
  options: FetchLowScoresOptions = {},
): Promise<LowScoreSignal[]> {
  const env = options.env ?? process.env;
  const lookbackDays = options.lookbackDays ?? 30;
  const maxTraces = options.maxTraces ?? DEFAULT_AUTO_IMPROVE_MAX_TRACES;
  const fromTimestamp = daysAgoIso(lookbackDays);
  const toTimestamp = new Date(Date.now() + 60_000).toISOString();
  const queryOptions = {
    env,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    minRequestIntervalMs: options.minRequestIntervalMs,
  };

  const scores = options.dryRun
    ? dryRunImproveScores()
    : await loadLiveScores({ ...queryOptions, fromTimestamp, toTimestamp });

  const lowScores = prioritizeLowScoringSignals(scores.filter(isLowScoringSignal));
  const selectedTraceIds = selectTraceIdsForObservationLookup(lowScores, maxTraces);
  const projectId = options.dryRun
    ? "proj_dry_run"
    : await resolveLangfuseProjectId({ env, fetchImpl: options.fetchImpl, allowNetwork: true });
  const baseUrl = options.dryRun ? "https://langfuse.example" : langfuseBaseUrl(env);
  const observationsByTrace = new Map<string, LangfuseObservationRecord[]>();

  const signals: LowScoreSignal[] = [];
  for (const score of lowScores) {
    const value = numericScoreValue(score.value);
    if (value === undefined) {
      continue;
    }
    if (score.traceId && !selectedTraceIds.has(score.traceId)) {
      continue;
    }
    const kind = score.name === PR_COMMENT_FEEDBACK_SCORE ? "feedback" : "eval";
    const metadataStage = stringMeta(score.metadata, "stage");
    const metadataCategory = stringMeta(score.metadata, "category");
    const observations = score.traceId
      ? await observationsForTrace({
          traceId: score.traceId,
          cache: observationsByTrace,
          dryRun: Boolean(options.dryRun),
          fromTimestamp,
          toTimestamp,
          queryOptions,
        })
      : [];

    const inferred = inferStageAndCategory({
      metadataStage,
      metadataCategory,
      observations,
      scoreName: score.name,
      value,
    });

    signals.push({
      score,
      kind,
      value,
      traceId: score.traceId,
      stage: inferred.stage,
      category: inferred.category,
      skillPath: inferred.skillPath,
      observations,
      traceUrl:
        projectId && score.traceId ? langfuseTraceUrl(baseUrl, projectId, score.traceId) : undefined,
    });
  }

  return signals;
}

async function loadLiveScores(options: {
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  minRequestIntervalMs?: number;
  fromTimestamp: string;
  toTimestamp: string;
}): Promise<LangfuseScoreRecord[]> {
  const feedback = await listLangfuseScores({
    name: PR_COMMENT_FEEDBACK_SCORE,
    dataType: "NUMERIC",
    valueMax: 0,
    fromTimestamp: options.fromTimestamp,
    toTimestamp: options.toTimestamp,
    env: options.env,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    minRequestIntervalMs: options.minRequestIntervalMs,
  });
  const evalScores = await listLangfuseScores({
    name: ["recall", "precision"],
    dataType: "NUMERIC",
    fromTimestamp: options.fromTimestamp,
    toTimestamp: options.toTimestamp,
    env: options.env,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    minRequestIntervalMs: options.minRequestIntervalMs,
  });
  return [...feedback, ...evalScores];
}

export function prioritizeLowScoringSignals(scores: LangfuseScoreRecord[]): LangfuseScoreRecord[] {
  return [...scores].sort((left, right) => {
    const leftFeedback = left.name === PR_COMMENT_FEEDBACK_SCORE ? 0 : 1;
    const rightFeedback = right.name === PR_COMMENT_FEEDBACK_SCORE ? 0 : 1;
    if (leftFeedback !== rightFeedback) {
      return leftFeedback - rightFeedback;
    }
    return scoreTimestampMs(right) - scoreTimestampMs(left);
  });
}

export function selectTraceIdsForObservationLookup(
  scores: LangfuseScoreRecord[],
  maxTraces: number,
): Set<string> {
  const selected = new Set<string>();
  const limit = Number.isInteger(maxTraces) && maxTraces > 0 ? maxTraces : DEFAULT_AUTO_IMPROVE_MAX_TRACES;
  for (const score of scores) {
    const traceId = score.traceId;
    if (!traceId || selected.has(traceId)) {
      continue;
    }
    if (selected.size >= limit) {
      break;
    }
    selected.add(traceId);
  }
  return selected;
}

async function observationsForTrace(input: {
  traceId: string;
  cache: Map<string, LangfuseObservationRecord[]>;
  dryRun: boolean;
  fromTimestamp: string;
  toTimestamp: string;
  queryOptions: {
    env: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    minRequestIntervalMs?: number;
  };
}): Promise<LangfuseObservationRecord[]> {
  const cached = input.cache.get(input.traceId);
  if (cached) {
    return cached;
  }
  const observations = input.dryRun
    ? dryRunImproveObservations(input.traceId)
    : await listLangfuseObservations({
        traceId: input.traceId,
        fromStartTime: input.fromTimestamp,
        toStartTime: input.toTimestamp,
        ...input.queryOptions,
      });
  input.cache.set(input.traceId, observations);
  return observations;
}

function scoreTimestampMs(score: LangfuseScoreRecord): number {
  const parsed = Date.parse(score.timestamp ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isLowScoringSignal(score: LangfuseScoreRecord): boolean {
  const value = numericScoreValue(score.value);
  if (value === undefined) {
    return false;
  }
  if (score.name === PR_COMMENT_FEEDBACK_SCORE) {
    return value <= 0;
  }
  if (score.name === "recall" || score.name === "precision") {
    return value < 1;
  }
  return false;
}

function inferStageAndCategory(input: {
  metadataStage?: string;
  metadataCategory?: string;
  observations: LangfuseObservationRecord[];
  scoreName: string;
  value: number;
}): { stage?: string; category?: string; skillPath?: string } {
  const observationStages = input.observations
    .map((observation) => stageFromObservation(observation))
    .filter((stage): stage is string => Boolean(stage));

  let stage = input.metadataStage;
  let category = input.metadataCategory;

  if (!stage && observationStages.length === 1) {
    stage = observationStages[0];
  }

  if (!stage && input.scoreName === "precision" && input.value < 1) {
    stage = observationStages.includes("critic-and-verifier")
      ? "critic-and-verifier"
      : observationStages.find((item) => item !== "context-and-intent");
  }

  if (!stage && input.scoreName === "recall" && input.value < 1) {
    stage = observationStages.find(
      (item) => item !== "critic-and-verifier" && item !== "context-and-intent",
    );
  }

  if (!stage && observationStages.length > 0) {
    stage = observationStages[0];
  }

  const skillPath =
    (stage ? skillPathForStage(stage) : undefined) ??
    (category ? skillPathForStage(category) : undefined);

  return { stage, category, skillPath };
}

function stageFromObservation(observation: LangfuseObservationRecord): string | undefined {
  const metadataStage = stringMeta(observation.metadata, "stage");
  if (metadataStage) {
    return metadataStage;
  }
  const name = observation.name ?? "";
  const match = name.match(/^stage:(.+)$/);
  return match?.[1];
}

function stringMeta(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
