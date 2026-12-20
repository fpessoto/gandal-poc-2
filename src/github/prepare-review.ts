import type { Finding, ReviewOutput } from "../llm/schema.js";
import { parseUnifiedDiff, resolveCommentAnchor, type CommentAnchor } from "./diff.js";
import { renderInlineComment } from "./inline-comment.js";

export interface ReviewCommentPayload {
  path: string;
  body: string;
  line: number;
  side: "RIGHT";
  start_line?: number;
  start_side?: "RIGHT";
}

export interface PreparedFinding {
  finding: Finding;
  anchor?: CommentAnchor;
}

export interface PreparedReviewComments {
  comments: ReviewCommentPayload[];
  inlineFindings: Finding[];
  fallbackFindings: Finding[];
}

export function prepareReviewComments(
  review: ReviewOutput,
  diffText: string,
): PreparedReviewComments {
  const diff = parseUnifiedDiff(diffText);
  const comments: ReviewCommentPayload[] = [];
  const inlineFindings: Finding[] = [];
  const fallbackFindings: Finding[] = [];

  for (const finding of review.findings) {
    const anchor = resolveCommentAnchor(diff, finding);
    if (!anchor) {
      fallbackFindings.push(finding);
      continue;
    }

    comments.push(toCommentPayload(finding, anchor));
    inlineFindings.push(finding);
  }

  return { comments, inlineFindings, fallbackFindings };
}

export function toCommentPayload(finding: Finding, anchor: CommentAnchor): ReviewCommentPayload {
  const payload: ReviewCommentPayload = {
    path: anchor.path,
    body: renderInlineComment(finding, anchor),
    line: anchor.line,
    side: "RIGHT",
  };

  if (anchor.startLine && anchor.startLine !== anchor.line) {
    payload.start_line = anchor.startLine;
    payload.start_side = "RIGHT";
  }

  return payload;
}
