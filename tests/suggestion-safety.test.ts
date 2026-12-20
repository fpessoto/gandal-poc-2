import { describe, expect, it } from "vitest";
import { parseUnifiedDiff, resolveCommentAnchor } from "../src/github/diff.js";
import { renderInlineComment } from "../src/github/inline-comment.js";
import { prepareReviewComments } from "../src/github/prepare-review.js";
import {
  commentRangesOverlap,
  evaluateSuggestionSafety,
  isSafeReplacement,
  snapAnchorBlankSeparators,
} from "../src/github/suggestion-safety.js";
import type { CommentAnchor } from "../src/github/diff.js";

const PR3_DIFF = `diff --git a/examples/synthetic-app/src/inventory.ts b/examples/synthetic-app/src/inventory.ts
index b9190db..b63f2f5 100644
--- a/examples/synthetic-app/src/inventory.ts
+++ b/examples/synthetic-app/src/inventory.ts
@@ -4,6 +4,8 @@ export interface InventoryItem {
   quantity: number;
 }
 
+const api_key = "synthetic_inventory_key_7c1e9b4d2a8f";
+
 export function isAvailable(item: InventoryItem, requested: number): boolean {
   return requested > 0 && item.quantity >= requested;
 }
@@ -22,3 +24,33 @@ export function reserve(item: InventoryItem, requested: number): InventoryItem {
 export function findBySku(items: InventoryItem[], sku: string): InventoryItem | undefined {
   return items.find((item) => item.sku === sku);
 }
+
+export function findBySkuFromDb(sku: string): string {
+  return \`SELECT * FROM inventory WHERE sku = '\${sku}'\`;
+}
+
+export function adjustStock(item: InventoryItem, delta: number): InventoryItem {
+  item.quantity = item.quantity + delta;
+  if (item.quantity < 0) {
+    item.quantity = 0;
+  }
+  return item;
+}
+
+export function applyBulkDiscount(items: InventoryItem[]): InventoryItem[] {
+  try {
+    const discounted: InventoryItem[] = [];
+    for (const item of items) {
+      if (item.quantity >= 17) {
+        discounted.push({
+          ...item,
+          quantity: item.quantity - 3,
+        });
+      } else {
+        discounted.push(item);
+      }
+    }
+    return discounted;
+  } catch {}
+  return items;
+}
`;

const ADJUST_STOCK_REPLACEMENT = `export function adjustStock(item: InventoryItem, delta: number): InventoryItem {
  const newQuantity = Math.max(0, item.quantity + delta);
  return {
    ...item,
    quantity: newQuantity,
  };
}`;

const adjustStockFinding = {
  severity: "low" as const,
  category: "immutability",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 30,
  endLine: 36,
  title: "Direct object mutation in adjustStock",
  explanation: "adjustStock modifies item.quantity on the passed parameter.",
  impact: "Mutating objects in place can leak shared state across callers.",
  suggestion:
    "Return a new object with the updated quantity.\n\n```ts\n" +
    ADJUST_STOCK_REPLACEMENT +
    "\n```",
  replacement: ADJUST_STOCK_REPLACEMENT,
};

function anchorFromDiff(line: number, endLine?: number): CommentAnchor {
  const finding = {
    ...adjustStockFinding,
    line,
    endLine,
  };
  const anchor = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), finding);
  if (!anchor) {
    throw new Error(`Unable to resolve anchor for lines ${line}-${endLine ?? line}`);
  }
  return anchor;
}

describe("suggestion line-range safety", () => {
  it("degrades the PR #3 regression where start_line is the previous function's closing brace", () => {
    const anchor = anchorFromDiff(30, 36);

    expect(anchor.startLine).toBe(30);
    expect(anchor.line).toBe(36);
    expect(anchor.originalLines[0]).toBe("}");
    expect(anchor.originalLines).toContain(
      "export function adjustStock(item: InventoryItem, delta: number): InventoryItem {",
    );

    const safety = evaluateSuggestionSafety(ADJUST_STOCK_REPLACEMENT, anchor);
    expect(safety.safe).toBe(false);
    expect(safety.reason).toBe("adjacent-closer");
    expect(isSafeReplacement(ADJUST_STOCK_REPLACEMENT, anchor)).toBe(false);

    const markdown = renderInlineComment(adjustStockFinding, anchor);
    expect(markdown).not.toContain("```suggestion");
    expect(markdown).toContain("```ts");
    expect(markdown).toContain("export function adjustStock");
  });

  it("does not emit a destructive suggestion for the live PR #3 comment payload", () => {
    const prepared = prepareReviewComments(
      {
        summary: "One mutation finding.",
        verdict: "comment",
        findings: [adjustStockFinding],
      },
      PR3_DIFF,
    );

    expect(prepared.comments).toHaveLength(1);
    expect(prepared.comments[0]?.start_line).toBe(30);
    expect(prepared.comments[0]?.line).toBe(36);
    expect(prepared.comments[0]?.body).not.toContain("```suggestion");
    expect(prepared.comments[0]?.body).toContain("```ts");
  });

  it("allows a clickable suggestion when the range is the complete target function", () => {
    const finding = {
      ...adjustStockFinding,
      line: 32,
      endLine: 38,
    };
    const anchor = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), finding);
    expect(anchor?.originalLines[0]).toBe(
      "export function adjustStock(item: InventoryItem, delta: number): InventoryItem {",
    );
    expect(anchor?.originalLines.at(-1)).toBe("}");
    expect(isSafeReplacement(ADJUST_STOCK_REPLACEMENT, anchor)).toBe(true);

    const markdown = renderInlineComment(finding, anchor);
    expect(markdown).toContain("```suggestion");
    expect(markdown).toContain("const newQuantity = Math.max(0, item.quantity + delta);");
  });

  it("snaps a leading blank separator and keeps a safe suggestion on the remaining range", () => {
    const finding = {
      ...adjustStockFinding,
      line: 31,
      endLine: 38,
    };
    const resolved = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), finding);
    expect(resolved?.originalLines[0]).toBe("");

    const snapped = snapAnchorBlankSeparators(resolved!, ADJUST_STOCK_REPLACEMENT);
    expect(snapped.startLine).toBe(32);
    expect(snapped.line).toBe(38);
    expect(snapped.originalLines[0]).toBe(
      "export function adjustStock(item: InventoryItem, delta: number): InventoryItem {",
    );
    expect(isSafeReplacement(ADJUST_STOCK_REPLACEMENT, resolved)).toBe(true);

    const prepared = prepareReviewComments(
      {
        summary: "One mutation finding.",
        verdict: "comment",
        findings: [finding],
      },
      PR3_DIFF,
    );
    expect(prepared.comments[0]?.start_line).toBe(32);
    expect(prepared.comments[0]?.line).toBe(38);
    expect(prepared.comments[0]?.body).toContain("```suggestion");
  });

  it("degrades when the range is an incomplete function body", () => {
    const anchor = anchorFromDiff(32, 36);
    expect(anchor.originalLines.at(-1)).toBe("  }");
    expect(evaluateSuggestionSafety(ADJUST_STOCK_REPLACEMENT, anchor).reason).toBe("mismatched-scope");
    expect(renderInlineComment({ ...adjustStockFinding, line: 32, endLine: 36 }, anchor)).not.toContain(
      "```suggestion",
    );
  });

  it("degrades when the range swallows the next declaration", () => {
    const replacement = `${ADJUST_STOCK_REPLACEMENT}

export function applyBulkDiscount(items: InventoryItem[]): InventoryItem[] {
  return items;
}`;
    const anchor = anchorFromDiff(32, 40);
    expect(anchor.originalLines).toContain(
      "export function applyBulkDiscount(items: InventoryItem[]): InventoryItem[] {",
    );
    expect(evaluateSuggestionSafety(replacement, anchor).safe).toBe(false);
    expect(evaluateSuggestionSafety(replacement, anchor).reason).toBe("unrelated-lines");
  });

  it("still allows a precise single-line suggestion", () => {
    const finding = {
      severity: "high" as const,
      category: "security-and-secrets",
      file: "examples/synthetic-app/src/inventory.ts",
      line: 29,
      title: "SQL injection",
      explanation: "The query interpolates sku.",
      impact: "A crafted SKU could change the SQL statement.",
      suggestion: "Use a parameterized query.",
      replacement: "  return { query: 'SELECT * FROM inventory WHERE sku = ?', params: [sku] };",
    };
    const anchor = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), finding);
    expect(isSafeReplacement(finding.replacement, anchor)).toBe(true);
    expect(renderInlineComment(finding, anchor)).toContain("```suggestion");
  });

  it("degrades overlapping inline comment ranges instead of emitting destructive suggestions", () => {
    const sqlFinding = {
      severity: "high" as const,
      category: "injection",
      file: "examples/synthetic-app/src/inventory.ts",
      line: 28,
      endLine: 30,
      title: "SQL Injection vulnerability in findBySkuFromDb",
      explanation: "The query interpolates sku.",
      impact: "A crafted SKU could change the SQL statement.",
      suggestion: "Use a parameterized query.",
      replacement: `export function findBySkuFromDb(sku: string): { query: string; params: string[] } {
  return {
    query: 'SELECT * FROM inventory WHERE sku = ?',
    params: [sku],
  };
}`,
    };

    const sqlAnchor = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), sqlFinding);
    const mutationAnchor = resolveCommentAnchor(parseUnifiedDiff(PR3_DIFF), {
      ...adjustStockFinding,
      line: 32,
      endLine: 38,
    });
    expect(sqlAnchor && mutationAnchor && commentRangesOverlap(sqlAnchor, mutationAnchor)).toBe(false);

    const overlappingMutation = {
      ...adjustStockFinding,
      line: 30,
      endLine: 38,
    };
    const prepared = prepareReviewComments(
      {
        summary: "Two overlapping findings.",
        verdict: "request_changes",
        findings: [sqlFinding, overlappingMutation],
      },
      PR3_DIFF,
    );

    expect(prepared.comments).toHaveLength(2);
    expect(prepared.comments[0]?.body).not.toContain("```suggestion");
    expect(prepared.comments[1]?.body).not.toContain("```suggestion");
    expect(prepared.comments[0]?.body).toContain("```ts");
    expect(prepared.comments[1]?.body).toContain("```ts");
  });

  it("rejects replacements that contain markdown fences or redaction markers", () => {
    const anchor = anchorFromDiff(29);
    expect(isSafeReplacement("```ts\nconst x = 1;\n```", anchor)).toBe(false);
    expect(isSafeReplacement("const apiKey = '[REDACTED:secret]';", anchor)).toBe(false);
  });
});
