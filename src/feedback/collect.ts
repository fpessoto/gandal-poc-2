import { isGandalfComment } from "../github/comment.js";
import { isGandalfFindingComment } from "../github/inline-comment.js";
import { extractGandalfTraceContext } from "../github/meta.js";
import { parseRepository } from "../github/client.js";
import type { LangfuseScorePayload } from "../eval/langfuse-scores.js";
import { dryRunFeedbackFixture } from "./fixtures.js";
import { FeedbackGitHubClient } from "./github.js";
import {
  buildFeedbackScorePayload,
  mapReactionToScore,
  postFeedbackScores,
  type GitHubReactionContent,
} from "./langfuse.js";

export type GandalfCommentKind = "review" | "review-comment" | "issue-comment";

export interface CollectedComment {
  id: string;
  kind: GandalfCommentKind;
  body: string;
  url: string;
  repo: string;
  prNumber: number;
  parentTraceId?: string;
}

export interface CollectedReaction {
  id: string;
  commentId: string;
  content: string;
  userLogin: string;
}

export interface FeedbackCollectionOptions {
  dryRun?: boolean;
  repo?: string;
  prNumber?: number;
  recentLimit?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

export interface FeedbackCollectionResult {
  mode: "dry-run" | "live";
  collected: number;
  posted: number;
  skipped: number;
  positive: number;
  negative: number;
  payloads: LangfuseScorePayload[];
  skippedReasons: string[];
  langfuseAttempted: boolean;
  langfusePosted: boolean;
  langfuseError?: string;
}

export async function collectPullRequestFeedback(
  options: FeedbackCollectionOptions = {},
): Promise<FeedbackCollectionResult> {
  const env = options.env ?? process.env;
  const dryRun = Boolean(options.dryRun);
  const snapshot = dryRun
    ? dryRunFeedbackFixture()
    : await loadLiveSnapshot({
        repo: options.repo ?? env.GITHUB_REPOSITORY,
        prNumber: options.prNumber,
        recentLimit: options.recentLimit,
        env,
        fetchImpl: options.fetchImpl,
      });

  const commentsById = new Map(snapshot.comments.map((comment) => [comment.id, comment]));
  const payloads: LangfuseScorePayload[] = [];
  const skippedReasons: string[] = [];
  let collected = 0;
  let skipped = 0;
  let positive = 0;
  let negative = 0;

  for (const reaction of snapshot.reactions) {
    const mapped = mapReactionToScore(reaction.content);
    if (mapped === undefined) {
      skipped += 1;
      skippedReasons.push(`reaction ${reaction.id}: unsupported content ${reaction.content}`);
      continue;
    }

    const comment = commentsById.get(reaction.commentId);
    if (!comment || !isGandalfFeedbackTarget(comment.body)) {
      skipped += 1;
      skippedReasons.push(`reaction ${reaction.id}: not a Gandalf review comment`);
      continue;
    }

    const context = extractGandalfTraceContext(comment.body);
    const traceId = context.traceId ?? comment.parentTraceId;
    if (!traceId) {
      skipped += 1;
      skippedReasons.push(`reaction ${reaction.id}: missing Langfuse trace id`);
      continue;
    }

    collected += 1;
    if (mapped === 1) {
      positive += 1;
    } else {
      negative += 1;
    }

    payloads.push(
      buildFeedbackScorePayload({
        commentId: comment.id,
        reactionId: reaction.id,
        reaction: reaction.content as GitHubReactionContent,
        traceId,
        repo: comment.repo,
        prNumber: comment.prNumber,
        commentUrl: comment.url,
        userLogin: reaction.userLogin,
        stage: context.stage,
        category: context.category,
      }),
    );
  }

  let posted = 0;
  let langfuseAttempted = false;
  let langfusePosted = false;
  let langfuseError: string | undefined;

  if (dryRun) {
    posted = payloads.length;
  } else if (payloads.length > 0) {
    const result = await postFeedbackScores({
      payloads,
      env,
      fetchImpl: options.fetchImpl,
    });
    langfuseAttempted = result.attempted;
    langfusePosted = result.posted;
    langfuseError = result.error;
    posted = result.posted ? payloads.length : 0;
    if (!result.attempted) {
      skipped += payloads.length;
      skippedReasons.push("Langfuse keys were not set, so scores were not posted.");
    } else if (!result.posted) {
      skipped += payloads.length;
      skippedReasons.push(result.error ?? "Langfuse score post failed.");
    }
  }

  return {
    mode: dryRun ? "dry-run" : "live",
    collected,
    posted,
    skipped,
    positive,
    negative,
    payloads,
    skippedReasons,
    langfuseAttempted,
    langfusePosted,
    langfuseError,
  };
}

export function renderFeedbackSummary(result: FeedbackCollectionResult): string {
  const lines = [
    "# Gandalf online PR feedback",
    "",
    `- Mode: \`${result.mode}\``,
    `- collected: ${result.collected}`,
    `- posted: ${result.posted}`,
    `- skipped: ${result.skipped}`,
    `- positive: ${result.positive}`,
    `- negative: ${result.negative}`,
    "",
  ];

  if (result.mode === "dry-run") {
    lines.push("Dry-run used deterministic local fixture reactions and made no network calls.", "");
  } else if (!result.langfuseAttempted && result.payloads.length > 0) {
    lines.push("Langfuse keys were not set, so scores were not posted.", "");
  } else if (result.langfuseError) {
    lines.push(`Langfuse score post failed: ${result.langfuseError}`, "");
  }

  return lines.join("\n");
}

function isGandalfFeedbackTarget(body: string): boolean {
  return isGandalfComment(body) || isGandalfFindingComment(body);
}

async function loadLiveSnapshot(options: {
  repo?: string;
  prNumber?: number;
  recentLimit?: number;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<{ comments: CollectedComment[]; reactions: CollectedReaction[] }> {
  const { owner, repo } = parseRepository(options.repo);
  const client = new FeedbackGitHubClient(options.env.GITHUB_TOKEN ?? "", options.fetchImpl);
  const prNumbers = options.prNumber
    ? [options.prNumber]
    : await client.listRecentPullNumbers(owner, repo, options.recentLimit ?? 20);

  const comments: CollectedComment[] = [];
  const reactions: CollectedReaction[] = [];
  for (const prNumber of prNumbers) {
    const snapshot = await client.collectPullRequestComments(owner, repo, prNumber);
    comments.push(...snapshot.comments);
    reactions.push(...snapshot.reactions);
  }
  return { comments, reactions };
}
