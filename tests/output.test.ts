import { describe, expect, it } from "vitest";
import { parseReviewOutput } from "../src/llm/schema.js";

describe("structured review output parsing", () => {
  it("parses valid JSON and fenced JSON", () => {
    const payload = {
      summary: "One issue found.",
      verdict: "request_changes",
      findings: [
        {
          severity: "high",
          category: "correctness-and-bugs",
          file: "src/inventory.ts",
          line: 8,
          title: "Inverted stock check",
          explanation: "Availability returns true when quantity is zero.",
          impact: "Orders can reserve items that are not actually in stock.",
          suggestion:
            "Use item.quantity >= requested.\n\n```ts\nreturn requested > 0 && item.quantity >= requested;\n```",
          replacement: "return requested > 0 && item.quantity >= requested;",
          endLine: 8,
        },
      ],
    };

    expect(parseReviewOutput(JSON.stringify(payload)).findings).toHaveLength(1);
    expect(parseReviewOutput(JSON.stringify(payload)).findings[0]?.suggestion).toContain("```ts");
    expect(parseReviewOutput("```json\n" + JSON.stringify(payload) + "\n```").verdict).toBe(
      "request_changes",
    );
    expect(
      parseReviewOutput("```json\n" + JSON.stringify(payload) + "\n```").findings[0]?.suggestion,
    ).toContain("item.quantity >= requested");
  });

  it("rejects output that does not match the schema", () => {
    expect(() => parseReviewOutput(JSON.stringify({ summary: "nope" }))).toThrow(/validation/);
  });

  it("drops empty optional replacement and endLine values from model output", () => {
    const parsed = parseReviewOutput(
      JSON.stringify({
        summary: "One issue found.",
        verdict: "comment",
        findings: [
          {
            severity: "medium",
            category: "correctness-and-bugs",
            file: "src/profiles/load.ts",
            line: 7,
            endLine: 0,
            title: "Silent empty catch",
            explanation: "The catch block ignores the failure.",
            impact: "Callers cannot tell a missing profile from an outage.",
            suggestion: "Rethrow a wrapped error instead of swallowing it.",
            replacement: "   ",
          },
        ],
      }),
    );

    expect(parsed.findings[0]?.replacement).toBeUndefined();
    expect(parsed.findings[0]?.endLine).toBeUndefined();
  });
});
