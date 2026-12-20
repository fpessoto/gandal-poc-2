import path from "node:path";
import { describe, expect, it } from "vitest";
import { runReview } from "../src/review/pipeline.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "../src/llm/types.js";
import type { Finding } from "../src/llm/schema.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const logicDiff = path.join(repoRoot, "examples/synthetic-app/diffs/logic.diff");

const duplicateCorrectness: Finding = {
  severity: "medium",
  category: "correctness-and-bugs",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 32,
  endLine: 37,
  title: "adjustStock mutates caller-owned stock",
  explanation: "adjustStock writes item.quantity in place.",
  impact: "Shared inventory objects can be corrupted.",
  suggestion: "Return a new item.",
};

const duplicateMaintainability: Finding = {
  severity: "low",
  category: "maintainability",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 32,
  endLine: 37,
  title: "adjustStock mutation is hard to follow",
  explanation: "The adjustStock helper mutates its input.",
  impact: "Intent is unclear to the next engineer.",
  suggestion: "Use a pure helper.",
};

const falsePositive: Finding = {
  severity: "low",
  category: "maintainability",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 8,
  title: "Intentional rename looks noisy",
  explanation: "A local rename is not a defect.",
  impact: "This would distract from the real bug.",
  suggestion: "Leave the rename as-is.",
};

class ScriptedAdapter implements LlmAdapter {
  readonly provider = "mock";
  readonly requests: LlmRequest[] = [];
  private readonly impl: (request: LlmRequest) => Promise<string> | string;

  constructor(impl: (request: LlmRequest) => Promise<string> | string) {
    this.impl = impl;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    const text = await this.impl(request);
    return {
      text,
      model: request.model,
      provider: this.provider,
      latencyMs: 1,
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
    };
  }
}

function reviewJson(findings: Finding[], verdict: "approve" | "comment" | "request_changes" = "comment"): string {
  return JSON.stringify({
    summary: "Scripted stage output.",
    verdict,
    findings,
  });
}

describe("3-layer review pipeline", () => {
  it("propagates the context-stage intent brief to specialist stages", async () => {
    const adapter = new ScriptedAdapter((request) => {
      if (request.system.includes("Stage role: context")) {
        return JSON.stringify({
          summary: "The ticket asks to keep stock non-negative.",
          intent: "Prevent inventory underflow during reservation.",
          acceptanceCriteria: ["Quantity must stay non-negative"],
          invariants: ["Stock never goes below zero"],
          diffMatchesIntent: false,
          mismatchNotes: "The diff subtracts without a guard.",
        });
      }
      if (request.system.includes("Stage role: critic")) {
        return reviewJson([], "approve");
      }
      expect(request.user).toContain("Intent brief:");
      expect(request.user).toContain("Prevent inventory underflow during reservation.");
      expect(request.user).toContain("Quantity must stay non-negative");
      return reviewJson([]);
    });

    const result = await runReview({
      dryRun: true,
      diffPath: logicDiff,
      repoRoot,
      env: {},
      llm: adapter,
      prContext: {
        title: "Prevent stock underflow",
        body: "Fixes #12",
      },
      ticketContext: "Issue #12: quantity must remain non-negative after reserve.",
    });

    expect(adapter.requests.some((request) => request.system.includes("Stage role: context"))).toBe(true);
    expect(adapter.requests.filter((request) => request.user.includes("Intent brief:")).length).toBeGreaterThanOrEqual(3);
    expect(result.intentBrief?.intent).toContain("Prevent inventory underflow");
    expect(result.comment).toContain("Specialist findings:");
  });

  it("lets the critic dedupe overlapping findings, drop false positives, and refine severity", async () => {
    const adapter = new ScriptedAdapter((request) => {
      if (request.system.includes("Stage role: context")) {
        return JSON.stringify({
          summary: "Intent brief",
          intent: "Review inventory helpers",
          acceptanceCriteria: [],
          invariants: [],
          diffMatchesIntent: true,
          mismatchNotes: "",
        });
      }
      if (request.system.includes("Current stage: correctness-and-bugs")) {
        return reviewJson([duplicateCorrectness], "comment");
      }
      if (request.system.includes("Current stage: maintainability")) {
        return reviewJson([duplicateMaintainability, falsePositive], "comment");
      }
      if (request.system.includes("Stage role: critic")) {
        expect(request.user).toContain("Candidate findings (JSON):");
        expect(request.user).toContain("adjustStock mutates caller-owned stock");
        return reviewJson(
          [
            {
              ...duplicateCorrectness,
              severity: "high",
              title: "adjustStock mutates caller-owned stock and can hide underflow",
            },
          ],
          "request_changes",
        );
      }
      return reviewJson([]);
    });

    const result = await runReview({
      dryRun: true,
      diffPath: logicDiff,
      repoRoot,
      env: {},
      llm: adapter,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.severity).toBe("high");
    expect(result.findings[0]?.category).toBe("correctness-and-bugs");
    expect(result.comment).toContain("Specialist findings: 3 -> Verified final findings: 1 (2 deduplicated/filtered)");
  });

  it("falls back to deterministically deduplicated specialist findings when the critic fails", async () => {
    const adapter = new ScriptedAdapter((request) => {
      if (request.system.includes("Stage role: context")) {
        return JSON.stringify({
          summary: "Intent brief",
          intent: "Review inventory helpers",
          acceptanceCriteria: [],
          invariants: [],
          diffMatchesIntent: true,
          mismatchNotes: "",
        });
      }
      if (request.system.includes("Current stage: correctness-and-bugs")) {
        return reviewJson([duplicateCorrectness], "comment");
      }
      if (request.system.includes("Current stage: maintainability")) {
        return reviewJson([duplicateMaintainability], "comment");
      }
      if (request.system.includes("Stage role: critic")) {
        throw new Error("critic timed out");
      }
      return reviewJson([]);
    });

    const result = await runReview({
      dryRun: true,
      diffPath: logicDiff,
      repoRoot,
      env: {},
      llm: adapter,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.severity).toBe("medium");
    expect(result.comment).toContain("Gandalf 2.0");
    expect(result.comment).toMatch(/Specialist findings: 2 -> Verified final findings: 1/);
  });

  it("continues with a fallback intent brief when no ticket is linked", async () => {
    const adapter = new ScriptedAdapter((request) => {
      if (request.system.includes("Stage role: context")) {
        throw new Error("context stage failed");
      }
      if (request.system.includes("Stage role: specialist")) {
        expect(request.user).toContain("Intent brief:");
        expect(request.user).toContain("No linked ticket was available");
      }
      if (request.system.includes("Stage role: critic")) {
        return reviewJson([]);
      }
      return reviewJson([]);
    });

    const result = await runReview({
      dryRun: true,
      diffPath: logicDiff,
      repoRoot,
      env: {},
      llm: adapter,
      title: "Local dry-run without a ticket",
    });

    expect(result.intentBrief?.mismatchNotes).toMatch(/No linked GitHub issue/i);
    expect(result.comment).toContain("**Verdict:**");
  });
});
