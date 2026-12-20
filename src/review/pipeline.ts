import { readFile } from "node:fs/promises";
import { loadAgentConfig } from "../config/load.js";
import type { LoadedAgentConfig, LoadedSkill, StageRole } from "../config/schema.js";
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
import {
  consolidateWithoutCritic,
  fallbackCriticReview,
  formatCriticSummaryLine,
  verifyCriticOutput,
  type CriticPassResult,
} from "./critic.js";
import {
  fallbackIntentBrief,
  INTENT_JSON_SCHEMA,
  parseIntentBrief,
  type IntentBrief,
} from "./intent.js";
import { buildSystemPrompt, buildUserPrompt } from "./prompt.js";
import { extractIssueReferences } from "./tickets.js";

export interface ReviewPrContext {
  title?: string;
  body?: string;
}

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
  prContext?: ReviewPrContext;
  ticketContext?: string;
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
  intentBrief?: IntentBrief;
}

interface ReviewTarget {
  diff: string;
  title: string;
  body: string;
  repoLabel: string;
  prNumber: string;
  headSha: string;
  owner?: string;
  repo?: string;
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
  const bodyRedaction = redactSecrets(pr.body, loaded.config.guardrails.redactSecrets);
  const ticketResolution = await resolveTicketContext({
    options,
    env,
    offline,
    pr,
    body: bodyRedaction.text,
  });
  const ticketRedaction = redactSecrets(
    ticketResolution.ticketContext,
    loaded.config.guardrails.redactSecrets,
  );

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
    redactionCount: redaction.redactionCount + bodyRedaction.redactionCount + ticketRedaction.redactionCount,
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

  const contextSkills = skillsByRole(loaded.skills, "context");
  const specialistSkills = skillsByRole(loaded.skills, "specialist");
  const criticSkills = skillsByRole(loaded.skills, "critic");

  let spentUsd = 0;
  const totalUsage: LlmUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const stages: StageStatus[] = [];

  const intentSource = {
    title: pr.title,
    body: bodyRedaction.text,
    ticketContext: ticketRedaction.text,
    linkedIssues: ticketResolution.linkedIssues,
  };

  let intentBrief = fallbackIntentBrief(intentSource);
  for (const skill of contextSkills) {
    throwIfAborted(signal, timeoutSeconds);
    const userPrompt = buildUserPrompt({
      repo: pr.repoLabel,
      prNumber: pr.prNumber,
      title: pr.title,
      body: bodyRedaction.text,
      ticketContext: ticketRedaction.text,
      diff: redaction.text,
      truncated: budgeted.truncated,
    });
    const started = Date.now();
    try {
      const completion = await llm.complete({
        system: buildSystemPrompt(skill),
        user: userPrompt,
        model: loaded.config.model,
        signal,
        jsonSchema: INTENT_JSON_SCHEMA as unknown as Record<string, unknown>,
      });
      intentBrief = parseIntentBrief(completion.text);
      spentUsd = accountUsage({
        completion,
        totalUsage,
        spentUsd,
        maxCostUsd: loaded.config.limits.maxCostUsd,
      });
      stages.push({ id: skill.id, verdict: "comment", findingsCount: 0 });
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
          role: skill.role,
          latencyMs: completion.latencyMs,
          linkedIssueCount: ticketResolution.linkedIssues.length,
          diffMatchesIntent: intentBrief.diffMatchesIntent,
        },
      });
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        throw error;
      }
      intentBrief = fallbackIntentBrief(intentSource);
      stages.push({ id: skill.id, verdict: "comment", findingsCount: 0 });
      tracer.recordEvent(`stage:${skill.id}:fallback`, {
        role: "context",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const specialistOutputs: ReviewOutput[] = [];
  for (const skill of specialistSkills) {
    throwIfAborted(signal, timeoutSeconds);
    const userPrompt = buildUserPrompt({
      repo: pr.repoLabel,
      prNumber: pr.prNumber,
      title: pr.title,
      body: bodyRedaction.text,
      ticketContext: ticketRedaction.text,
      diff: redaction.text,
      truncated: budgeted.truncated,
      intentBrief,
    });
    const started = Date.now();
    const completion = await llm.complete({
      system: buildSystemPrompt(skill),
      user: userPrompt,
      model: loaded.config.model,
      signal,
    });
    const parsed = parseReviewOutput(completion.text);
    specialistOutputs.push(parsed);
    stages.push({
      id: skill.id,
      verdict: parsed.verdict,
      findingsCount: parsed.findings.length,
    });
    spentUsd = accountUsage({
      completion,
      totalUsage,
      spentUsd,
      maxCostUsd: loaded.config.limits.maxCostUsd,
    });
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
        role: skill.role,
        latencyMs: completion.latencyMs,
        findingsCount: parsed.findings.length,
        redactionCount: redaction.redactionCount,
      },
    });
  }

  const candidateFindings = specialistOutputs.flatMap((output) => output.findings);
  let criticResult: CriticPassResult = consolidateWithoutCritic(specialistOutputs, pr.diff);

  for (const skill of criticSkills) {
    const userPrompt = buildUserPrompt({
      repo: pr.repoLabel,
      prNumber: pr.prNumber,
      title: pr.title,
      body: bodyRedaction.text,
      ticketContext: ticketRedaction.text,
      diff: redaction.text,
      truncated: budgeted.truncated,
      intentBrief,
      candidateFindings,
    });
    const started = Date.now();
    try {
      throwIfAborted(signal, timeoutSeconds);
      const completion = await llm.complete({
        system: buildSystemPrompt(skill),
        user: userPrompt,
        model: loaded.config.model,
        signal,
      });
      criticResult = verifyCriticOutput(completion.text, specialistOutputs, pr.diff);
      spentUsd = accountUsage({
        completion,
        totalUsage,
        spentUsd,
        maxCostUsd: loaded.config.limits.maxCostUsd,
      });
      stages.push({
        id: skill.id,
        verdict: criticResult.review.verdict,
        findingsCount: criticResult.review.findings.length,
      });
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
          role: skill.role,
          latencyMs: completion.latencyMs,
          candidateFindings: criticResult.specialistFindingsCount,
          verifiedFindings: criticResult.verifiedFindingsCount,
          deduplicatedOrFiltered: criticResult.removedCount,
        },
      });
    } catch (error) {
      criticResult = fallbackCriticReview(
        specialistOutputs,
        pr.diff,
        error instanceof Error ? error.message : String(error),
      );
      stages.push({
        id: skill.id,
        verdict: criticResult.review.verdict,
        findingsCount: criticResult.review.findings.length,
      });
      tracer.recordEvent(`stage:${skill.id}:fallback`, {
        role: "critic",
        candidateFindings: criticResult.specialistFindingsCount,
        verifiedFindings: criticResult.verifiedFindingsCount,
        deduplicatedOrFiltered: criticResult.removedCount,
        reason: criticResult.fallbackReason ?? "critic stage failed",
      });
    }
  }

  const review = criticResult.review;
  const criticSummary = criticSkills.length > 0 ? formatCriticSummaryLine(criticResult) : undefined;
  const prepared = prepareReviewComments(review, pr.diff, { traceId: tracer.traceId });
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
    traceId: tracer.traceId,
    actionsRunUrl: links.actionsRunUrl,
    actionsRunId: links.actionsRunId,
    stages,
    criticSummary,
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
    specialistFindings: criticResult.specialistFindingsCount,
    verifiedFindings: criticResult.verifiedFindingsCount,
    criticFallback: criticResult.usedFallback,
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
    intentBrief,
  };
}

async function loadReviewTarget(input: {
  options: ReviewRunOptions;
  env: NodeJS.ProcessEnv;
  dryRun: boolean;
  offline: boolean;
}): Promise<ReviewTarget> {
  if (input.offline) {
    if (!input.options.diffPath) {
      throw new Error("Offline review requires a local diff path.");
    }
    const diff = await readFile(input.options.diffPath, "utf8");
    return {
      diff,
      title:
        input.options.prContext?.title?.trim() ||
        input.options.title?.trim() ||
        (input.dryRun ? "dry-run" : "offline-eval"),
      body: input.options.prContext?.body?.trim() || "",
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
    title: input.options.prContext?.title?.trim() || pull.title,
    body: input.options.prContext?.body?.trim() || pull.body,
    repoLabel: `${owner}/${repo}`,
    prNumber: String(pull.pullNumber),
    headSha: pull.headSha,
    owner,
    repo,
  };
}

async function resolveTicketContext(input: {
  options: ReviewRunOptions;
  env: NodeJS.ProcessEnv;
  offline: boolean;
  pr: ReviewTarget;
  body: string;
}): Promise<{
  ticketContext: string;
  linkedIssues: Array<{ number: number; title: string; body: string }>;
}> {
  if (input.options.ticketContext?.trim()) {
    return {
      ticketContext: input.options.ticketContext.trim(),
      linkedIssues: [],
    };
  }

  const references = extractIssueReferences(`${input.pr.title}\n${input.body}`, {
    skipNumber: Number(input.pr.prNumber) || undefined,
  });
  if (references.length === 0) {
    return { ticketContext: "", linkedIssues: [] };
  }

  if (input.offline || !input.pr.owner || !input.pr.repo) {
    return {
      ticketContext: references.map((reference) => `Linked issue #${reference.number}`).join("\n"),
      linkedIssues: [],
    };
  }

  const client = new GitHubClient(input.env.GITHUB_TOKEN ?? "", input.options.fetchImpl);
  const linkedIssues: Array<{ number: number; title: string; body: string }> = [];
  for (const reference of references) {
    const owner = reference.owner ?? input.pr.owner;
    const repo = reference.repo ?? input.pr.repo;
    try {
      const issue = await client.loadIssue(owner, repo, reference.number);
      linkedIssues.push(issue);
    } catch {
      linkedIssues.push({
        number: reference.number,
        title: `Issue #${reference.number}`,
        body: "Gandalf could not load this linked issue.",
      });
    }
  }

  return {
    ticketContext: linkedIssues
      .map((issue) => `#${issue.number}: ${issue.title}\n${issue.body}`.trim())
      .join("\n\n"),
    linkedIssues,
  };
}

function skillsByRole(skills: LoadedSkill[], role: StageRole): LoadedSkill[] {
  return skills.filter((skill) => skill.role === role);
}

function accountUsage(input: {
  completion: { usage: LlmUsage };
  totalUsage: LlmUsage;
  spentUsd: number;
  maxCostUsd: number;
}): number {
  input.totalUsage.inputTokens += input.completion.usage.inputTokens;
  input.totalUsage.outputTokens += input.completion.usage.outputTokens;
  input.totalUsage.totalTokens += input.completion.usage.totalTokens;
  const spentUsd =
    input.spentUsd +
    estimateCostUsd(input.completion.usage.inputTokens, input.completion.usage.outputTokens);
  assertCostBudget(spentUsd, input.maxCostUsd);
  return spentUsd;
}

export function buildSessionId(prNumber: string, env: NodeJS.ProcessEnv): string {
  const runId = env.GITHUB_RUN_ID ?? env.GANDALF_RUN_ID ?? "local";
  return `pr-${prNumber}-run-${runId}`;
}
