import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { COMMENT_MARKER, renderReviewComment } from "../src/github/comment.js";
import { FINDING_MARKER, renderInlineComment } from "../src/github/inline-comment.js";
import { extractTraceId, parseGandalfMeta } from "../src/github/meta.js";
import { collectPullRequestFeedback } from "../src/feedback/collect.js";
import { parseFeedbackCliArgs } from "../src/feedback/cli.js";
import {
  DRY_RUN_TRACE_FROM_META,
  DRY_RUN_TRACE_FROM_URL,
} from "../src/feedback/fixtures.js";
import {
  buildFeedbackScorePayload,
  feedbackScoreId,
  mapReactionToScore,
} from "../src/feedback/langfuse.js";

describe("Gandalf trace metadata extraction", () => {
  it("parses the HTML metadata marker", () => {
    const body = [
      FINDING_MARKER,
      "<!-- gandalf-meta: traceId=abc123 stage=security category=security -->",
      "**Critical** · `security`",
    ].join("\n");

    expect(parseGandalfMeta(body)).toEqual({
      traceId: "abc123",
      stage: "security",
      category: "security",
    });
    expect(extractTraceId(body)).toBe("abc123");
  });

  it("parses existing Langfuse trace URLs from already-posted reviews", () => {
    const body = [
      COMMENT_MARKER,
      "| Trace | [View trace in Langfuse](https://langfuse.example/project/proj_123/traces/ba27166d8c20619e942f380d75fb3e32) |",
    ].join("\n");

    expect(extractTraceId(body)).toBe("ba27166d8c20619e942f380d75fb3e32");
  });

  it("prefers the metadata marker when both a marker and a URL are present", () => {
    const body = [
      "<!-- gandalf-meta: traceId=from-meta -->",
      "https://langfuse.example/project/proj_123/traces/from-url",
    ].join("\n");
    expect(extractTraceId(body)).toBe("from-meta");
  });

  it("writes a parseable metadata marker on new review and inline comments", () => {
    const review = renderReviewComment({
      review: {
        summary: "Gandalf found 1 finding worth reading (1 critical).",
        verdict: "comment",
        findings: [],
      },
      model: "gemini-3.5-flash-lite",
      provider: "gemini",
      sessionId: "pr-12-run-99",
      configHash: "abcdef1234567890",
      skillVersion: "1234567890abcdef",
      redactionCount: 0,
      truncated: false,
      dryRun: false,
      traceId: "trace-xyz",
      traceUrl: "https://langfuse.example/project/proj_123/traces/trace-xyz",
    });
    expect(review).toContain("<!-- gandalf-meta: traceId=trace-xyz stage=review -->");
    expect(extractTraceId(review)).toBe("trace-xyz");

    const inline = renderInlineComment(
      {
        severity: "high",
        category: "security",
        file: "src/inventory.ts",
        line: 12,
        title: "Possible SQL injection",
        explanation: "The query interpolates untrusted input.",
        impact: "A crafted value could change the query.",
        suggestion: "Use a bound parameter.",
      },
      undefined,
      { meta: { traceId: "trace-xyz", stage: "security", category: "security" } },
    );
    expect(inline).toContain(
      "<!-- gandalf-meta: traceId=trace-xyz stage=security category=security -->",
    );
  });
});

describe("feedback score mapping and idempotency", () => {
  it("maps +1 to 1 and -1 to 0", () => {
    expect(mapReactionToScore("+1")).toBe(1);
    expect(mapReactionToScore("-1")).toBe(0);
    expect(mapReactionToScore("laugh")).toBeUndefined();
  });

  it("builds a deterministic SHA-256 score id", () => {
    const id = feedbackScoreId("201", "9002");
    expect(id).toBe(
      createHash("sha256").update("pr_comment_feedback:201:9002", "utf8").digest("hex"),
    );
    expect(feedbackScoreId("201", "9002")).toBe(id);
    expect(feedbackScoreId("201", "9003")).not.toBe(id);
  });

  it("attaches useful metadata to the Langfuse score payload", () => {
    const payload = buildFeedbackScorePayload({
      commentId: "201",
      reactionId: "9002",
      reaction: "-1",
      traceId: DRY_RUN_TRACE_FROM_META,
      repo: "fpessoto/gandal-poc-2",
      prNumber: 3,
      commentUrl: "https://github.com/fpessoto/gandal-poc-2/pull/3#discussion_r201",
      userLogin: "reviewer-b",
      stage: "security",
      category: "security",
    });

    expect(payload).toMatchObject({
      id: feedbackScoreId("201", "9002"),
      name: "pr_comment_feedback",
      value: 0,
      dataType: "NUMERIC",
      traceId: DRY_RUN_TRACE_FROM_META,
    });
    expect(payload.metadata).toMatchObject({
      repo: "fpessoto/gandal-poc-2",
      pr_number: 3,
      reaction_user: "reviewer-b",
      category: "security",
    });
  });
});

describe("feedback collector dry-run", () => {
  it("parses CLI flags", () => {
    expect(parseFeedbackCliArgs(["--dry-run", "--repo", "fpessoto/gandal-poc-2", "--pr", "3"])).toEqual({
      dryRun: true,
      repo: "fpessoto/gandal-poc-2",
      prNumber: 3,
      help: false,
    });
  });

  it("collects fixture reactions without network calls or API keys", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("dry-run feedback must not call the network");
    });

    const result = await collectPullRequestFeedback({
      dryRun: true,
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.mode).toBe("dry-run");
    expect(result.collected).toBe(3);
    expect(result.posted).toBe(3);
    expect(result.positive).toBe(2);
    expect(result.negative).toBe(1);
    expect(result.skipped).toBe(2);
    expect(result.payloads.map((payload) => payload.traceId).sort()).toEqual(
      [DRY_RUN_TRACE_FROM_META, DRY_RUN_TRACE_FROM_URL, DRY_RUN_TRACE_FROM_URL].sort(),
    );
    expect(new Set(result.payloads.map((payload) => payload.id)).size).toBe(3);
  });
});
