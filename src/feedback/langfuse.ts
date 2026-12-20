import { createHash } from "node:crypto";
import { postLangfuseScores, type LangfuseScorePayload } from "../eval/langfuse-scores.js";
import { LANGFUSE_SCORES_WRITE_PATH } from "../observability/langfuse-query.js";

export const PR_COMMENT_FEEDBACK_SCORE = "pr_comment_feedback";

export type GitHubReactionContent = "+1" | "-1";

export interface FeedbackScoreInput {
  commentId: string;
  reactionId: string;
  reaction: GitHubReactionContent;
  traceId: string;
  repo: string;
  prNumber: number;
  commentUrl: string;
  userLogin: string;
  stage?: string;
  category?: string;
}

export function mapReactionToScore(reaction: string): 0 | 1 | undefined {
  if (reaction === "+1") {
    return 1;
  }
  if (reaction === "-1") {
    return 0;
  }
  return undefined;
}

export function feedbackScoreId(commentId: string, reactionId: string): string {
  return createHash("sha256")
    .update(`pr_comment_feedback:${commentId}:${reactionId}`, "utf8")
    .digest("hex");
}

export function buildFeedbackScorePayload(input: FeedbackScoreInput): LangfuseScorePayload {
  const value = mapReactionToScore(input.reaction);
  if (value === undefined) {
    throw new Error(`Unsupported GitHub reaction: ${input.reaction}`);
  }

  const metadata: Record<string, string | number | boolean> = {
    repo: input.repo,
    pr_number: input.prNumber,
    comment_url: input.commentUrl,
    reaction_user: input.userLogin,
    comment_id: input.commentId,
    reaction_id: input.reactionId,
    reaction: input.reaction,
  };
  if (input.stage) {
    metadata.stage = input.stage;
  }
  if (input.category) {
    metadata.category = input.category;
  }

  return {
    id: feedbackScoreId(input.commentId, input.reactionId),
    traceId: input.traceId,
    name: PR_COMMENT_FEEDBACK_SCORE,
    value,
    dataType: "NUMERIC",
    comment: `GitHub ${input.reaction} from ${input.userLogin} on ${input.commentUrl}`,
    metadata,
  };
}

export async function postFeedbackScores(options: {
  payloads: LangfuseScorePayload[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<{ attempted: boolean; posted: boolean; error?: string }> {
  return postLangfuseScores(options);
}

export { LANGFUSE_SCORES_WRITE_PATH };
