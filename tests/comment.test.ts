import { describe, expect, it } from "vitest";
import { COMMENT_MARKER, renderReviewComment } from "../src/github/comment.js";

describe("PR comment rendering", () => {
  it("renders verdict, findings, guardrail badge, model, and session id", () => {
    const markdown = renderReviewComment({
      review: {
        summary: "Há um segredo hardcoded.",
        verdict: "request_changes",
        findings: [
          {
            severity: "critical",
            category: "security-and-secrets",
            file: "src/inventory.ts",
            line: 7,
            title: "Hardcoded credential detected",
            explanation: "A chave foi redigida antes do modelo.",
            suggestion: "Mover para variável de ambiente.",
          },
        ],
      },
      model: "gemini-3.5-flash-lite",
      provider: "gemini",
      sessionId: "pr-12-run-99",
      configHash: "abcdef1234567890",
      skillVersion: "1234567890abcdef",
      redactionCount: 2,
      truncated: false,
      dryRun: false,
    });

    expect(markdown).toContain(COMMENT_MARKER);
    expect(markdown).toContain("Request changes");
    expect(markdown).toContain("CRITICAL");
    expect(markdown).toContain("gemini-3.5-flash-lite");
    expect(markdown).toContain("pr-12-run-99");
    expect(markdown).toContain("2 redação");
    expect(markdown).toContain("src/inventory.ts:7");
  });
});
