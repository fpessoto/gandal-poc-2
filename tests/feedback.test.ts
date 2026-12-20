import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { COMMENT_MARKER, renderReviewComment } from "../src/github/comment.js";
import { FINDING_MARKER, renderInlineComment } from "../src/github/inline-comment.js";
import { extractTraceId, parseGandalfMeta } from "../src/github/meta.js";
import { collectPullRequestFeedback } from "../src/feedback/collect.js";
import { parseFeedbackCliArgs } from "../src/feedback/cli.js";
import { FeedbackGitHubClient } from "../src/feedback/github.js";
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

describe("live GitHub feedback collection", () => {
  const owner = "fpessoto";
  const repo = "gandal-poc-2";
  const prNumber = 9;
  const reviewTraceId = "ba27166d8c20619e942f380d75fb3e32";

  it("reads PR reviews for parentTraceId and queries reactions only on comments", async () => {
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requested.push(url);
      const pathname = new URL(url).pathname;

      if (pathname === `/repos/${owner}/${repo}/pulls/${prNumber}/reviews`) {
        return jsonResponse([
          {
            id: 6432139713,
            body: [
              COMMENT_MARKER,
              "| Trace | [View trace in Langfuse](https://langfuse.example/project/proj_123/traces/" +
                reviewTraceId +
                ") |",
            ].join("\n"),
            html_url: `https://github.com/${owner}/${repo}/pull/${prNumber}#pullrequestreview-6432139713`,
            user: { login: "gandalf" },
          },
        ]);
      }

      if (pathname === `/repos/${owner}/${repo}/pulls/${prNumber}/comments`) {
        return jsonResponse([
          {
            id: 201,
            body: [
              FINDING_MARKER,
              "**High** · `correctness`",
              "",
              "**Silent stock underflow**",
            ].join("\n"),
            html_url: `https://github.com/${owner}/${repo}/pull/${prNumber}#discussion_r201`,
            pull_request_review_id: 6432139713,
            user: { login: "gandalf" },
          },
        ]);
      }

      if (pathname === `/repos/${owner}/${repo}/issues/${prNumber}/comments`) {
        return jsonResponse([
          {
            id: 302,
            body: [
              COMMENT_MARKER,
              "<!-- gandalf-meta: traceId=" + DRY_RUN_TRACE_FROM_META + " stage=review -->",
            ].join("\n"),
            html_url: `https://github.com/${owner}/${repo}/pull/${prNumber}#issuecomment-302`,
            user: { login: "gandalf" },
          },
        ]);
      }

      if (pathname === `/repos/${owner}/${repo}/pulls/comments/201/reactions`) {
        return jsonResponse([{ id: 9003, content: "+1", user: { login: "reviewer-c" } }]);
      }

      if (pathname === `/repos/${owner}/${repo}/issues/comments/302/reactions`) {
        return jsonResponse([{ id: 9001, content: "-1", user: { login: "reviewer-a" } }]);
      }

      if (/\/pulls\/\d+\/reviews\/\d+\/reactions$/.test(pathname)) {
        return jsonResponse({ message: "Not Found" }, 404);
      }

      return jsonResponse({ message: `unexpected ${pathname}` }, 500);
    });

    const client = new FeedbackGitHubClient("test-token", fetchImpl as unknown as typeof fetch);
    const snapshot = await client.collectPullRequestComments(owner, repo, prNumber);

    expect(requested.some((url) => url.includes(`/pulls/${prNumber}/reviews?`))).toBe(true);
    expect(requested.some((url) => /\/pulls\/\d+\/reviews\/\d+\/reactions/.test(url))).toBe(false);
    expect(requested.some((url) => url.includes("/pulls/comments/201/reactions"))).toBe(true);
    expect(requested.some((url) => url.includes("/issues/comments/302/reactions"))).toBe(true);

    const review = snapshot.comments.find((comment) => comment.id === "review-6432139713");
    const inline = snapshot.comments.find((comment) => comment.id === "201");
    const issue = snapshot.comments.find((comment) => comment.id === "issue-302");

    expect(review?.kind).toBe("review");
    expect(inline?.parentTraceId).toBe(reviewTraceId);
    expect(issue?.kind).toBe("issue-comment");
    expect(snapshot.reactions).toEqual([
      { id: "9003", commentId: "201", content: "+1", userLogin: "reviewer-c" },
      { id: "9001", commentId: "issue-302", content: "-1", userLogin: "reviewer-a" },
    ]);
  });

  it("maps inherited parentTraceId scores without calling review reaction endpoints", async () => {
    const requested: string[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requested.push(url);
      const parsed = new URL(url);
      const pathname = parsed.pathname;

      if (pathname === `/repos/${owner}/${repo}/pulls/${prNumber}/reviews`) {
        return jsonResponse([
          {
            id: 6432139713,
            body: [
              COMMENT_MARKER,
              "| Trace | [View trace in Langfuse](https://langfuse.example/project/proj_123/traces/" +
                reviewTraceId +
                ") |",
            ].join("\n"),
          },
        ]);
      }
      if (pathname === `/repos/${owner}/${repo}/pulls/${prNumber}/comments`) {
        return jsonResponse([
          {
            id: 202,
            body: [FINDING_MARKER, "**High** · `correctness`"].join("\n"),
            pull_request_review_id: 6432139713,
          },
        ]);
      }
      if (pathname === `/repos/${owner}/${repo}/issues/${prNumber}/comments`) {
        return jsonResponse([]);
      }
      if (pathname === `/repos/${owner}/${repo}/pulls/comments/202/reactions`) {
        return jsonResponse([{ id: 9003, content: "+1", user: { login: "reviewer-c" } }]);
      }
      if (pathname === "/api/public/scores") {
        return jsonResponse({ id: "score" });
      }
      if (/\/reviews\/\d+\/reactions$/.test(pathname)) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      return jsonResponse({ message: `unexpected ${pathname}` }, 500);
    });

    const result = await collectPullRequestFeedback({
      dryRun: false,
      repo: `${owner}/${repo}`,
      prNumber,
      env: {
        GITHUB_TOKEN: "test-token",
        LANGFUSE_PUBLIC_KEY: "pk",
        LANGFUSE_SECRET_KEY: "sk",
        LANGFUSE_BASE_URL: "https://langfuse.example",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(requested.some((url) => /\/reviews\/\d+\/reactions/.test(url))).toBe(false);
    expect(result.mode).toBe("live");
    expect(result.collected).toBe(1);
    expect(result.posted).toBe(1);
    expect(result.payloads[0]?.traceId).toBe(reviewTraceId);
    expect(result.payloads[0]?.metadata).toMatchObject({
      comment_id: "202",
      reaction_id: "9003",
    });
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
