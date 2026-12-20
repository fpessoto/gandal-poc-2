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

export interface FetchLowScoresOptions {
  dryRun?: boolean;
  lookbackDays?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export async function fetchLowScoringSignals(
  options: FetchLowScoresOptions = {},
): Promise<LowScoreSignal[]> {
  const env = options.env ?? process.env;
  const lookbackDays = options.lookbackDays ?? 30;
  const fromTimestamp = daysAgoIso(lookbackDays);
  const toTimestamp = new Date(Date.now() + 60_000).toISOString();

  const scores = options.dryRun
    ? dryRunImproveScores()
    : await loadLiveScores({ env, fetchImpl: options.fetchImpl, fromTimestamp, toTimestamp });

  const lowScores = scores.filter(isLowScoringSignal);
  const projectId = options.dryRun
    ? "proj_dry_run"
    : await resolveLangfuseProjectId({ env, fetchImpl: options.fetchImpl, allowNetwork: true });
  const baseUrl = options.dryRun ? "https://langfuse.example" : langfuseBaseUrl(env);

  const signals: LowScoreSignal[] = [];
  for (const score of lowScores) {
    const value = numericScoreValue(score.value);
    if (value === undefined) {
      continue;
    }
    const kind = score.name === PR_COMMENT_FEEDBACK_SCORE ? "feedback" : "eval";
    const metadataStage = stringMeta(score.metadata, "stage");
    const metadataCategory = stringMeta(score.metadata, "category");
    const observations = score.traceId
      ? options.dryRun
        ? dryRunImproveObservations(score.traceId)
        : await listLangfuseObservations({
            traceId: score.traceId,
            fromStartTime: fromTimestamp,
            toStartTime: toTimestamp,
            env,
            fetchImpl: options.fetchImpl,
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
  fromTimestamp: string;
  toTimestamp: string;
}): Promise<LangfuseScoreRecord[]> {
  const [feedback, evalScores] = await Promise.all([
    listLangfuseScores({
      name: PR_COMMENT_FEEDBACK_SCORE,
      dataType: "NUMERIC",
      valueMax: 0,
      fromTimestamp: options.fromTimestamp,
      toTimestamp: options.toTimestamp,
      env: options.env,
      fetchImpl: options.fetchImpl,
    }),
    listLangfuseScores({
      name: ["recall", "precision"],
      dataType: "NUMERIC",
      fromTimestamp: options.fromTimestamp,
      toTimestamp: options.toTimestamp,
      env: options.env,
      fetchImpl: options.fetchImpl,
    }),
  ]);
  return [...feedback, ...evalScores];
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
