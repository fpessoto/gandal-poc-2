import { describe, expect, it } from "vitest";
import { parseUnifiedDiff, resolveCommentAnchor } from "../src/github/diff.js";
import { prepareReviewComments } from "../src/github/prepare-review.js";

const DIFF = `diff --git a/examples/synthetic-app/src/inventory.ts b/examples/synthetic-app/src/inventory.ts
index 1111111..2222222 100644
--- a/examples/synthetic-app/src/inventory.ts
+++ b/examples/synthetic-app/src/inventory.ts
@@ -1,8 +1,14 @@
 export interface InventoryItem {
   sku: string;
   name: string;
   quantity: number;
 }
 
+const api_key = "secret";
+const awsAccessKey = "AKIAEXAMPLE";
+
 export function isAvailable(item: InventoryItem, requested: number): boolean {
-  return requested > 0 && item.quantity >= requested;
+  const query = \`SELECT * FROM inventory WHERE sku = '\${item.sku}'\`;
+  return requested > 0 && item.quantity >= requested && query.length > 0;
 }
@@ -20,3 +26,6 @@ export function findBySku(items: InventoryItem[], sku: string): InventoryItem | u
   return items.find((item) => item.sku === sku);
 }
+
+export function ping(): string {
+  return "ok";
+}
`;

const finding = {
  severity: "high" as const,
  category: "security-and-secrets",
  file: "examples/synthetic-app/src/inventory.ts",
  line: 11,
  title: "Possible SQL injection",
  explanation: "The query interpolates sku.",
  impact: "A crafted SKU could change the SQL statement.",
  suggestion: "Use a parameterized query.",
};

describe("diff line mapping", () => {
  it("maps RIGHT-side added and context lines from unified diff hunks", () => {
    const parsed = parseUnifiedDiff(DIFF);
    const file = parsed.files[0];
    expect(file?.path).toBe("examples/synthetic-app/src/inventory.ts");

    const added = file?.lines.find((line) => line.content.includes("SELECT *"));
    expect(added).toMatchObject({ side: "RIGHT", line: 11, kind: "add" });

    const context = file?.lines.find((line) => line.content.includes("export function isAvailable"));
    expect(context).toMatchObject({ side: "RIGHT", kind: "context" });

    const deleted = file?.lines.find((line) => line.kind === "delete");
    expect(deleted?.side).toBe("LEFT");
  });

  it("anchors a finding to line + side RIGHT", () => {
    const anchor = resolveCommentAnchor(parseUnifiedDiff(DIFF), finding);
    expect(anchor).toEqual({
      path: "examples/synthetic-app/src/inventory.ts",
      line: 11,
      side: "RIGHT",
      originalLines: ["  const query = `SELECT * FROM inventory WHERE sku = '${item.sku}'`;"],
    });
  });

  it("uses start_line for a multi-line finding in the same hunk", () => {
    const anchor = resolveCommentAnchor(parseUnifiedDiff(DIFF), {
      ...finding,
      line: 11,
      endLine: 12,
    });
    expect(anchor).toMatchObject({
      path: "examples/synthetic-app/src/inventory.ts",
      startLine: 11,
      startSide: "RIGHT",
      line: 12,
      side: "RIGHT",
    });
    expect(anchor?.originalLines).toHaveLength(2);
  });

  it("falls back when the line is outside the pull request diff hunks", () => {
    const prepared = prepareReviewComments(
      {
        summary: "One finding.",
        verdict: "comment",
        findings: [{ ...finding, line: 99 }],
      },
      DIFF,
    );

    expect(prepared.comments).toHaveLength(0);
    expect(prepared.fallbackFindings).toHaveLength(1);
    expect(prepared.inlineFindings).toHaveLength(0);
  });

  it("resolves a unique path suffix and rejects multi-hunk ranges", () => {
    const suffixAnchor = resolveCommentAnchor(parseUnifiedDiff(DIFF), {
      ...finding,
      file: "inventory.ts",
    });
    expect(suffixAnchor?.path).toBe("examples/synthetic-app/src/inventory.ts");

    const crossHunk = resolveCommentAnchor(parseUnifiedDiff(DIFF), {
      ...finding,
      line: 12,
      endLine: 29,
    });
    expect(crossHunk).toBeUndefined();
  });
});
