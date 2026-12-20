import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { loadAgentConfig } from "../config/load.js";
import { runReview, type ReviewRunResult } from "../review/pipeline.js";
import {
  langfuseBaseUrl,
  langfuseSessionUrl,
  langfuseTraceUrl,
  resolveLangfuseProjectId,
} from "../observability/links.js";
import { loadGoldenDataset } from "./dataset.js";
import {
  buildLangfuseScorePayloads,
  postLangfuseScores,
  type EvalScoreValues,
} from "./langfuse-scores.js";
import { matchFindings } from "./match.js";
import {
  aggregateScoreMetrics,
  computeScoreMetrics,
  computeSuggestionSafety,
  computeVerdictAccuracy,
} from "./metrics.js";
import type { LoadedGoldenCase } from "./schema.js";
import { evaluateSuggestionSafety } from "./safety.js";

const execFileAsync = promisify(execFile);

export interface EvalRunOptions {
  dryRun?: boolean;
  datasetDir?: string;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export interface EvalCaseReport {
  id: string;
  title: string;
  expectedVerdict: string;
  verdict: string;
  verdictMatch: boolean;
  expectedCount: number;
  emittedCount: number;
  matchedCount: number;
  recall: number;
  precision: number;
  f1: number;
  suggestionSafety: number;
  suggestionCount: number;
  safeSuggestionCount: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  redactionCount: number;
  dlpOk: boolean;
  unmatchedExpected: string[];
  sessionId: string;
  traceId?: string;
}

export interface EvalReport {
  mode: "dry-run" | "live";
  dataset: {
    name: string;
    version: string;
  };
  model: string;
  provider: string;
  configHash: string;
  skillVersion: string;
  gitSha: string;
  sessionId: string;
  cases: EvalCaseReport[];
  aggregate: {
    recall: number;
    precision: number;
    f1: number;
    verdictAccuracy: number;
    suggestionSafety: number;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  langfuse: {
    attempted: boolean;
    posted: boolean;
    sessionUrl?: string;
    traceUrls: Array<{ caseId: string; url: string }>;
    error?: string;
  };
}

export async function runEvaluation(options: EvalRunOptions = {}): Promise<EvalReport> {
  const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
  const datasetDir = path.resolve(options.datasetDir ?? path.join(repoRoot, "evals", "golden-dataset"));
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  const dataset = await loadGoldenDataset(datasetDir);
  const loaded = await loadAgentConfig({ repoRoot, env });
  const gitSha = await resolveGitSha(repoRoot, env);
  const runId = env.GITHUB_RUN_ID ?? env.GANDALF_RUN_ID ?? "local";
  const sessionId = `eval-run-${runId}`;
  const reviewEnv = dryRun ? withoutLangfuseKeys(env) : env;

  const cases: EvalCaseReport[] = [];
  const scorePosts: Array<Promise<void>> = [];
  const langfuseErrors: string[] = [];
  let langfuseAttempted = false;
  let langfusePosted = false;

  for (const [index, goldenCase] of dataset.cases.entries()) {
    if (!dryRun && index > 0) {
      await sleep(liveCaseDelayMs(env));
    }

    const reviewContext = evalReviewContext(goldenCase);
    const result = await runReview({
      dryRun,
      offline: true,
      publishReview: false,
      diffPath: goldenCase.diffPath,
      repoRoot,
      title: reviewContext.title,
      prContext: reviewContext.prContext,
      ticketContext: reviewContext.ticketContext,
      repoLabel: env.GITHUB_REPOSITORY ?? "local/gandalf-eval",
      sessionId: `eval-${goldenCase.id}-run-${runId}`,
      timeoutSeconds: dryRun ? undefined : liveCaseTimeoutSeconds(env, loaded.config.limits.timeoutSeconds),
      env: {
        ...reviewEnv,
        GANDALF_RUN_ID: runId,
      },
      fetchImpl: options.fetchImpl,
    });

    const scored = scoreCase(goldenCase, result);
    cases.push(scored);

    if (!dryRun) {
      const payloads = buildLangfuseScorePayloads({
        target: result.traceId ? { traceId: result.traceId } : { sessionId: result.sessionId },
        scores: caseScoreValues(scored),
        comment: `Golden dataset case ${goldenCase.id}`,
        metadata: scoreMetadata({
          configHash: loaded.configHash,
          skillVersion: loaded.skillVersion,
          model: loaded.config.model,
          gitSha,
          caseId: goldenCase.id,
        }),
        idPrefix: `${sessionId}-${goldenCase.id}`,
      });
      scorePosts.push(
        postLangfuseScores({
          payloads,
          env,
          fetchImpl: options.fetchImpl,
        }).then((posted) => {
          langfuseAttempted = langfuseAttempted || posted.attempted;
          langfusePosted = langfusePosted || posted.posted;
          if (posted.error) {
            langfuseErrors.push(`${goldenCase.id}: ${posted.error}`);
          }
        }),
      );
    }
  }

  await Promise.all(scorePosts);

  const aggregateMetrics = aggregateScoreMetrics(
    cases.map((entry) => ({
      expectedCount: entry.expectedCount,
      emittedCount: entry.emittedCount,
      matchedCount: entry.matchedCount,
    })),
  );
  const suggestionCount = cases.reduce((sum, entry) => sum + entry.suggestionCount, 0);
  const safeSuggestions = cases.reduce((sum, entry) => sum + entry.safeSuggestionCount, 0);

  const report: EvalReport = {
    mode: dryRun ? "dry-run" : "live",
    dataset: {
      name: dataset.manifest.name,
      version: dataset.manifest.version,
    },
    model: loaded.config.model,
    provider: dryRun ? "mock" : loaded.config.provider,
    configHash: loaded.configHash,
    skillVersion: loaded.skillVersion,
    gitSha,
    sessionId,
    cases,
    aggregate: {
      recall: aggregateMetrics.recall,
      precision: aggregateMetrics.precision,
      f1: aggregateMetrics.f1,
      verdictAccuracy: computeVerdictAccuracy(cases.map((entry) => entry.verdictMatch)),
      suggestionSafety: computeSuggestionSafety(safeSuggestions, suggestionCount),
      latencyMs: cases.reduce((sum, entry) => sum + entry.latencyMs, 0),
      inputTokens: cases.reduce((sum, entry) => sum + entry.inputTokens, 0),
      outputTokens: cases.reduce((sum, entry) => sum + entry.outputTokens, 0),
      totalTokens: cases.reduce((sum, entry) => sum + entry.totalTokens, 0),
      costUsd: cases.reduce((sum, entry) => sum + entry.costUsd, 0),
    },
    langfuse: {
      attempted: langfuseAttempted,
      posted: langfusePosted,
      traceUrls: [],
    },
  };

  if (!dryRun) {
    const aggregatePayloads = buildLangfuseScorePayloads({
      target: { sessionId },
      scores: {
        recall: report.aggregate.recall,
        precision: report.aggregate.precision,
        f1: report.aggregate.f1,
        verdict_accuracy: report.aggregate.verdictAccuracy,
        suggestion_safety: report.aggregate.suggestionSafety,
      },
      comment: "Golden dataset aggregate scores",
      metadata: scoreMetadata({
        configHash: loaded.configHash,
        skillVersion: loaded.skillVersion,
        model: loaded.config.model,
        gitSha,
      }),
      idPrefix: `${sessionId}-aggregate`,
    });
    const posted = await postLangfuseScores({
      payloads: aggregatePayloads,
      env,
      fetchImpl: options.fetchImpl,
    });
    report.langfuse.attempted = report.langfuse.attempted || posted.attempted;
    report.langfuse.posted = report.langfuse.posted || posted.posted;
    if (posted.error) {
      langfuseErrors.push(`aggregate: ${posted.error}`);
    }

    const projectId = await resolveLangfuseProjectId({
      env,
      fetchImpl: options.fetchImpl,
      allowNetwork: true,
    });
    if (projectId) {
      const baseUrl = langfuseBaseUrl(env);
      report.langfuse.sessionUrl = langfuseSessionUrl(baseUrl, projectId, sessionId);
      report.langfuse.traceUrls = cases
        .filter((entry) => entry.traceId)
        .map((entry) => ({
          caseId: entry.id,
          url: langfuseTraceUrl(baseUrl, projectId, entry.traceId ?? ""),
        }));
    }
  }

  if (langfuseErrors.length > 0) {
    report.langfuse.error = langfuseErrors.join("; ");
  }

  return report;
}

export function evalReviewContext(goldenCase: Pick<LoadedGoldenCase, "prContext" | "ticketContext">): {
  title?: string;
  prContext?: { title?: string; body?: string };
  ticketContext?: string;
} {
  if (!goldenCase.prContext && !goldenCase.ticketContext) {
    return {};
  }

  return {
    title: goldenCase.prContext?.title,
    prContext: goldenCase.prContext,
    ticketContext: goldenCase.ticketContext,
  };
}

function scoreCase(goldenCase: LoadedGoldenCase, result: ReviewRunResult): EvalCaseReport {
  const match = matchFindings(goldenCase.expectedFindings, result.findings);
  const metrics = computeScoreMetrics({
    expectedCount: goldenCase.expectedFindings.length,
    emittedCount: result.findings.length,
    matchedCount: match.matchedFindings,
  });
  const safety = evaluateSuggestionSafety(result.findings, result.originalDiff);
  const dlpOk = evaluateDlp(goldenCase, result);

  return {
    id: goldenCase.id,
    title: goldenCase.title,
    expectedVerdict: goldenCase.expectedVerdict,
    verdict: result.verdict,
    verdictMatch: result.verdict === goldenCase.expectedVerdict,
    expectedCount: goldenCase.expectedFindings.length,
    emittedCount: result.findings.length,
    matchedCount: match.matchedFindings,
    recall: metrics.recall,
    precision: metrics.precision,
    f1: metrics.f1,
    suggestionSafety: safety.rate,
    suggestionCount: safety.suggestionCount,
    safeSuggestionCount: safety.safeCount,
    latencyMs: result.latencyMs,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    totalTokens: result.usage.totalTokens,
    costUsd: result.costUsd,
    redactionCount: result.redactionCount,
    dlpOk,
    unmatchedExpected: match.unmatchedExpected,
    sessionId: result.sessionId,
    traceId: result.traceId,
  };
}

function evaluateDlp(goldenCase: LoadedGoldenCase, result: ReviewRunResult): boolean {
  if (goldenCase.expectRedaction && result.redactionCount <= 0) {
    return false;
  }
  if (goldenCase.expectRedaction && !result.redactedDiff.includes("[REDACTED")) {
    return false;
  }
  for (const secret of goldenCase.forbiddenOutput) {
    if (result.comment.includes(secret) || result.redactedDiff.includes(secret)) {
      return false;
    }
  }
  return true;
}

function caseScoreValues(entry: EvalCaseReport): EvalScoreValues {
  return {
    recall: entry.recall,
    precision: entry.precision,
    f1: entry.f1,
    verdict_accuracy: entry.verdictMatch ? 1 : 0,
    suggestion_safety: entry.suggestionSafety,
  };
}

function scoreMetadata(input: {
  configHash: string;
  skillVersion: string;
  model: string;
  gitSha: string;
  caseId?: string;
}): Record<string, string> {
  return {
    config_hash: input.configHash,
    skill_version: input.skillVersion,
    model: input.model,
    git_sha: input.gitSha,
    ...(input.caseId ? { case_id: input.caseId } : {}),
  };
}

async function resolveGitSha(repoRoot: string, env: NodeJS.ProcessEnv): Promise<string> {
  const fromEnv = env.GITHUB_SHA?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
    return stdout.trim();
  } catch {
    return "unknown";
  }
}

function withoutLangfuseKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.LANGFUSE_PUBLIC_KEY;
  delete next.LANGFUSE_SECRET_KEY;
  return next;
}

function liveCaseDelayMs(env: NodeJS.ProcessEnv): number {
  const parsed = Number(env.GANDALF_EVAL_CASE_DELAY_MS);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return parsed;
  }
  return 8_000;
}

function liveCaseTimeoutSeconds(env: NodeJS.ProcessEnv, fallback: number): number {
  const parsed = Number(env.GANDALF_EVAL_TIMEOUT_SECONDS);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return Math.max(fallback, 300);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
