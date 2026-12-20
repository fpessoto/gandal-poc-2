import { describe, expect, it } from "vitest";
import { applyDeterministicCriticSafeguards } from "../src/review/critic.js";
import { dedupeOverlappingFindings } from "../src/review/dedupe.js";
import type { Finding } from "../src/llm/schema.js";

const adjustStockCorrectness: Finding = {
  severity: "medium",
  category: "correctness-and-bugs",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 32,
  endLine: 37,
  title: "adjustStock mutates caller-owned stock",
  explanation: "adjustStock writes item.quantity in place and can hide underflow.",
  impact: "Shared inventory objects can be corrupted across callers.",
  suggestion: "Return a new item instead of mutating the input.",
};

const adjustStockMaintainability: Finding = {
  severity: "low",
  category: "maintainability",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 32,
  endLine: 37,
  title: "adjustStock mutation is hard to follow",
  explanation: "The adjustStock helper mutates its input and mixes update with clamping.",
  impact: "The next engineer cannot tell whether mutation is intentional.",
  suggestion: "Split the update into a pure helper.",
};

describe("deterministic cross-stage deduplication", () => {
  it("merges the duplicate adjustStock L32-37 findings and keeps the higher severity", () => {
    const result = dedupeOverlappingFindings([
      adjustStockCorrectness,
      adjustStockMaintainability,
    ]);

    expect(result.removedCount).toBe(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.severity).toBe("medium");
    expect(result.findings[0]?.category).toBe("correctness-and-bugs");
    expect(result.findings[0]?.line).toBe(32);
    expect(result.findings[0]?.endLine).toBe(37);
  });

  it("keeps unrelated findings on different ranges", () => {
    const other: Finding = {
      ...adjustStockCorrectness,
      line: 49,
      endLine: 55,
      title: "Empty catch swallows errors",
      explanation: "applyBulkDiscount ignores failures.",
    };
    const result = dedupeOverlappingFindings([adjustStockCorrectness, other]);
    expect(result.findings).toHaveLength(2);
    expect(result.removedCount).toBe(0);
  });

  it("drops findings whose file is not in the diff", () => {
    const diff = `diff --git a/examples/synthetic-app/src/inventory.ts b/examples/synthetic-app/src/inventory.ts
--- a/examples/synthetic-app/src/inventory.ts
+++ b/examples/synthetic-app/src/inventory.ts
@@ -32,6 +32,6 @@ export function adjustStock(item: InventoryItem, delta: number): InventoryItem {
+  item.quantity = item.quantity + delta;
`;
    const result = applyDeterministicCriticSafeguards(
      [
        adjustStockCorrectness,
        { ...adjustStockCorrectness, file: "src/missing.ts", title: "Not in the diff" },
      ],
      diff,
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe("examples/synthetic-app/src/inventory.ts");
  });
});
