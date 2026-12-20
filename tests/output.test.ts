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
          suggestion: "Use item.quantity >= requested.",
        },
      ],
    };

    expect(parseReviewOutput(JSON.stringify(payload)).findings).toHaveLength(1);
    expect(parseReviewOutput("```json\n" + JSON.stringify(payload) + "\n```").verdict).toBe(
      "request_changes",
    );
  });

  it("rejects output that does not match the schema", () => {
    expect(() => parseReviewOutput(JSON.stringify({ summary: "nope" }))).toThrow(/validation/);
  });
});
