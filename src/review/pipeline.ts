import { readFile } from "node:fs/promises";
import { loadAgentConfig } from "../config/load.js";
import type { LoadedAgentConfig } from "../config/schema.js";
import { TimeoutError } from "../errors.js";
import { GitHubClient, parseRepository, resolvePullRequestNumber } from "../github/client.js";
import { renderReviewComment, verdictToReviewEvent, type StageStatus } from "../github/comment.js";
import { prepareReviewComments } from "../github/prepare-review.js";
import { applyDiffBudget, assertCostBudget, estimateCostUsd } from "../guardrails/budget.js";
import { redactSecrets } from "../guardrails/dlp.js";
import { requestedMcpsFromConfig, validateMcpAllowlist } from "../guardrails/mcp.js";
import { createTimeout, isAbortError, throwIfAborted } from "../guardrails/timeout.js";
import { createLlmGateway } from "../llm/gateway.js";
import { parseReviewOutput } from "../llm/schema.js";
import type { Finding, ReviewOutput, Verdict } from "../llm/schema.js";
import type { LlmAdapter, LlmUsage } from "../llm/types.js";
import { createSessionTracer, type SessionTracer } from "../observability/langfuse.js";
import { resolveReviewLinks } from "../observability/links.js";
import { consolidateReviews } from "./consolidate.js";
import { buildSystemPrompt, buildUserPrompt } from "./prompt.js";

export interface ReviewRunOptions {
  dryRun?: boolean;
  offline?: boolean;
  publishReview?: boolean;
  diffPath?: string;
  repoRoot?: string;
  configPath?: string;
  sessionId?: string;
  title?: string;
  repoLabel?: string;
  timeoutSeconds?: number;
  env?: NodeJS.ProcessEnv;
  llm?: LlmAdapter;
  fetchImpl?: typeof fetch;
}

export interface ReviewRunResult {
  comment: string;
  sessionId: string;
  configHash: string;
  skillVersion: string;
  redactionCount: number;
  findingsCount: number;
  model: string;
  provider: string;
  dryRun: boolean;
  offline: boolean;
  verdict: Verdict;
  findings: Finding[];
  review: ReviewOutput;
  usage: LlmUsage;
  costUsd: number;
  latencyMs: number;
  traceId?: string;
  redactedDiff: string;
  originalDiff: string;
}

export async function runReview(options: ReviewRunOptions = {}): Promise<ReviewRunResult> {
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  const offline = Boolean(options.offline) || dryRun;
  const loaded = await loadAgentConfig({
    repoRoot: options.repoRoot,
    configPath: options.configPath,
    env,
  });

  validateMcpAllowlist(
    requestedMcpsFromConfig(loaded.config.guardrails.allowedMcps),
    loaded.config.guardrails.allowedMcps,
  );

  const timeoutSeconds = options.timeoutSeconds ?? loaded.config.limits.timeoutSeconds;
  const timeout = createTimeout(timeoutSeconds);
  const tracerBox: { current?: SessionTracer } = {};

  try {
    return await executeReview({
      options,
      env,
      dryRun,
      offline,
      loaded,
      timeoutSeconds,
      signal: timeout.signal,
      tracerBox,
    });
  } catch (error) {
    if (isAbortError(error) || timeout.signal.aborted) {
      throw new TimeoutError(`Review exceeded hard timeout of ${timeoutSeconds}s.`);
    }
    throw error;
  } finally {
    timeout.cancel();
    if (tracerBox.current) {
      await tracerBox.current.flush();
    }
  }
}

async function executeReview(input: {
  options: ReviewRunOptions;
  env: NodeJS.ProcessEnv;
  dryRun: boolean;
  offline: boolean;
  loaded: LoadedAgentConfig;
  timeoutSeconds: number;
  signal: AbortSignal;
  tracerBox: { current?: SessionTracer };
}): Promise<ReviewRunResult> {
  const { options, env, dryRun, offline, loaded, timeoutSeconds, signal, tracerBox } = input;
  throwIfAborted(signal, timeoutSeconds);

  const startedAt = Date.now();
  const pr = await loadReviewTarget({ options, env, dryRun, offline });
  const budgeted = applyDiffBudget(pr.diff, loaded.config.limits);
  const redaction = redactSecrets(budgeted.diff, loaded.config.guardrails.redactSecrets);

  const sessionId = options.sessionId?.trim() || buildSessionId(pr.prNumber, env);
  const tracer = createSessionTracer({
    sessionId,
    tags: {
      session_id: sessionId,
      model: loaded.config.model,
      provider: dryRun ? "mock" : loaded.config.provider,
      config_hash: loaded.configHash,
      skill_version: loaded.skillVersion,
      repo: pr.repoLabel,
      pr_number: pr.prNumber,
    },
    env,
    fetchImpl: options.fetchImpl,
  });
  tracerBox.current = tracer;
  tracer.recordEvent("guardrails", {
    redactionCount: redaction.redactionCount,
    truncated: budgeted.truncated,
    fileCount: budgeted.fileCount,
  });

  const llm =
    options.llm ??
    createLlmGateway({
      provider: loaded.config.provider,
      dryRun,
      env,
      fetchImpl: options.fetchImpl,
    });

  const userPrompt = buildUserPrompt({
    repo: pr.repoLabel,
    prNumber: pr.prNumber,
    title: pr.title,
    diff: redaction.text,
    truncated: budgeted.truncated,
  });

  const stageOutputs = [];
  const stages: StageStatus[] = [];
  let spentUsd = 0;
  const totalUsage: LlmUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  for (const skill of loaded.skills) {
    throwIfAborted(signal, timeoutSeconds);
    const started = Date.now();
    const completion = await llm.complete({
      system: buildSystemPrompt(skill),
      user: userPrompt,
      model: loaded.config.model,
      signal,
    });
    const parsed = parseReviewOutput(completion.text);
    stageOutputs.push(parsed);
    stages.push({
      id: skill.id,
      verdict: parsed.verdict,
      findingsCount: parsed.findings.length,
    });

    totalUsage.inputTokens += completion.usage.inputTokens;
    totalUsage.outputTokens += completion.usage.outputTokens;
    totalUsage.totalTokens += completion.usage.totalTokens;
    spentUsd += estimateCostUsd(completion.usage.inputTokens, completion.usage.outputTokens);
    assertCostBudget(spentUsd, loaded.config.limits.maxCostUsd);

    tracer.recordGeneration({
      name: `stage:${skill.id}`,
      model: loaded.config.model,
      input: userPrompt,
      output: completion.text,
      startTimeMs: started,
      endTimeMs: Date.now(),
      inputTokens: completion.usage.inputTokens,
      outputTokens: completion.usage.outputTokens,
      metadata: {
        stage: skill.id,
        latencyMs: completion.latencyMs,
        findingsCount: parsed.findings.length,
        redactionCount: redaction.redactionCount,
      },
    });
  }

  const review = consolidateReviews(stageOutputs);
  const prepared = prepareReviewComments(review, pr.diff);
  const links = await resolveReviewLinks({
    env,
    sessionId,
    traceId: tracer.traceId,
    fetchImpl: options.fetchImpl,
    allowNetwork: !offline,
  });
  const commentContext = {
    review,
    model: loaded.config.model,
    provider: dryRun ? "mock" : loaded.config.provider,
    sessionId,
    configHash: loaded.configHash,
    skillVersion: loaded.skillVersion,
    redactionCount: redaction.redactionCount,
    truncated: budgeted.truncated,
    dryRun: offline,
    sessionUrl: links.sessionUrl,
    traceUrl: links.traceUrl,
    actionsRunUrl: links.actionsRunUrl,
    actionsRunId: links.actionsRunId,
    stages,
  };
  const comment = renderReviewComment({
    ...commentContext,
    inlineCount: offline ? 0 : prepared.comments.length,
    fallbackFindings: offline ? review.findings : prepared.fallbackFindings,
    includeFindingsInBody: offline,
  });
  const fallbackComment = renderReviewComment({
    ...commentContext,
    inlineCount: 0,
    fallbackFindings: review.findings,
    includeFindingsInBody: false,
  });

  tracer.setOutput(comment);
  tracer.recordEvent("review_complete", {
    findingsCount: review.findings.length,
    verdict: review.verdict,
    inputTokens: totalUsage.inputTokens,
    outputTokens: totalUsage.outputTokens,
    inlineCount: prepared.comments.length,
    fallbackCount: prepared.fallbackFindings.length,
  });

  const publishReview = options.publishReview ?? !offline;
  if (publishReview) {
    const { owner, repo } = parseRepository(pr.repoLabel);
    const client = new GitHubClient(env.GITHUB_TOKEN ?? "", options.fetchImpl);
    await client.submitPullRequestReview({
      owner,
      repo,
      pullNumber: Number(pr.prNumber),
      commitId: pr.headSha,
      event: verdictToReviewEvent(review.verdict),
      body: comment,
      comments: prepared.comments,
      fallbackBody: fallbackComment,
    });
  }

  return {
    comment,
    sessionId,
    configHash: loaded.configHash,
    skillVersion: loaded.skillVersion,
    redactionCount: redaction.redactionCount,
    findingsCount: review.findings.length,
    model: loaded.config.model,
    provider: dryRun ? "mock" : loaded.config.provider,
    dryRun,
    offline,
    verdict: review.verdict,
    findings: review.findings,
    review,
    usage: totalUsage,
    costUsd: spentUsd,
    latencyMs: Date.now() - startedAt,
    traceId: tracer.traceId,
    redactedDiff: redaction.text,
    originalDiff: pr.diff,
  };
}

async function loadReviewTarget(input: {
  options: ReviewRunOptions;
  env: NodeJS.ProcessEnv;
  dryRun: boolean;
  offline: boolean;
}): Promise<{ diff: string; title: string; repoLabel: string; prNumber: string; headSha: string }> {
  if (input.offline) {
    if (!input.options.diffPath) {
      throw new Error("Offline review requires a local diff path.");
    }
    const diff = await readFile(input.options.diffPath, "utf8");
    return {
      diff,
      title: input.options.title?.trim() || (input.dryRun ? "dry-run" : "offline-eval"),
      repoLabel:
        input.options.repoLabel?.trim() ||
        input.env.GITHUB_REPOSITORY ||
        (input.dryRun ? "local/dry-run" : "local/offline-eval"),
      prNumber: input.env.PR_NUMBER ?? "0",
      headSha: input.dryRun ? "dry-run" : "offline-eval",
    };
  }

  const { owner, repo } = parseRepository(input.env.GITHUB_REPOSITORY);
  const pullNumber = await resolvePullRequestNumber(input.env);
  if (!pullNumber) {
    throw new Error("Unable to resolve pull request number from PR_NUMBER or GITHUB_EVENT_PATH.");
  }

  const client = new GitHubClient(input.env.GITHUB_TOKEN ?? "", input.options.fetchImpl);
  const pull = await client.loadPullRequest(owner, repo, pullNumber);
  return {
    diff: pull.diff,
    title: pull.title,
    repoLabel: `${owner}/${repo}`,
    prNumber: String(pull.pullNumber),
    headSha: pull.headSha,
  };
}

export function buildSessionId(prNumber: string, env: NodeJS.ProcessEnv): string {
  const runId = env.GITHUB_RUN_ID ?? env.GANDALF_RUN_ID ?? "local";
  return `pr-${prNumber}-run-${runId}`;
}
