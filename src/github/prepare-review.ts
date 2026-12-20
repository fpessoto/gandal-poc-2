import type { Finding, ReviewOutput } from "../llm/schema.js";
import { parseUnifiedDiff, resolveCommentAnchor, type CommentAnchor } from "./diff.js";
import { renderInlineComment } from "./inline-comment.js";
import type { GandalfMeta } from "./meta.js";
import { commentRangesOverlap, snapAnchorBlankSeparators } from "./suggestion-safety.js";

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
  meta: GandalfMeta = {},
): PreparedReviewComments {
  const diff = parseUnifiedDiff(diffText);
  const comments: ReviewCommentPayload[] = [];
  const inlineFindings: Finding[] = [];
  const fallbackFindings: Finding[] = [];
  const anchored: Array<{ finding: Finding; anchor: CommentAnchor }> = [];

  for (const finding of review.findings) {
    const resolved = resolveCommentAnchor(diff, finding);
    if (!resolved) {
      fallbackFindings.push(finding);
      continue;
    }

    const anchor = finding.replacement
      ? snapAnchorBlankSeparators(resolved, finding.replacement)
      : resolved;
    anchored.push({ finding, anchor });
    inlineFindings.push(finding);
  }

  const overlapping = overlappingAnchorIndexes(anchored.map((item) => item.anchor));

  for (const [index, item] of anchored.entries()) {
    comments.push(
      toCommentPayload(item.finding, item.anchor, {
        overlapsOtherComment: overlapping.has(index),
        meta: {
          traceId: meta.traceId,
          stage: item.finding.category,
          category: item.finding.category,
        },
      }),
    );
  }

  return { comments, inlineFindings, fallbackFindings };
}

export function toCommentPayload(
  finding: Finding,
  anchor: CommentAnchor,
  options: { overlapsOtherComment?: boolean; meta?: GandalfMeta } = {},
): ReviewCommentPayload {
  const payload: ReviewCommentPayload = {
    path: anchor.path,
    body: renderInlineComment(finding, anchor, options),
    line: anchor.line,
    side: "RIGHT",
  };

  if (anchor.startLine && anchor.startLine !== anchor.line) {
    payload.start_line = anchor.startLine;
    payload.start_side = "RIGHT";
  }

  return payload;
}

function overlappingAnchorIndexes(anchors: CommentAnchor[]): Set<number> {
  const overlapping = new Set<number>();
  for (let i = 0; i < anchors.length; i += 1) {
    const left = anchors[i];
    if (!left) {
      continue;
    }
    for (let j = i + 1; j < anchors.length; j += 1) {
      const right = anchors[j];
      if (!right) {
        continue;
      }
      if (commentRangesOverlap(left, right)) {
        overlapping.add(i);
        overlapping.add(j);
      }
    }
  }
  return overlapping;
}
