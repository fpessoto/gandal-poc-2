import { describe, expect, it } from "vitest";
import { renderInlineComment, isSafeReplacement } from "../src/github/inline-comment.js";
import type { CommentAnchor } from "../src/github/diff.js";

const finding = {
  severity: "high" as const,
  category: "security-and-secrets",
  file: "src/inventory.ts",
  line: 12,
  title: "Possible SQL injection",
  explanation: "The new query interpolates `item.sku` into a SQL string.",
  impact: "A crafted SKU could change the meaning of the query.",
  suggestion:
    "Use a parameterized query.\n\n```ts\nconst query = \"SELECT * FROM inventory WHERE sku = ?\";\n```",
  replacement: '  const query = "SELECT * FROM inventory WHERE sku = ?";',
};

const anchor: CommentAnchor = {
  path: "src/inventory.ts",
  line: 12,
  side: "RIGHT",
  originalLines: ["  const query = `SELECT * FROM inventory WHERE sku = '${item.sku}'`;"],
};

describe("inline comment formatting", () => {
  it("renders a scannable English finding with a clickable suggestion block", () => {
    const markdown = renderInlineComment(finding, anchor);

    expect(markdown).toContain("**High** · `security-and-secrets`");
    expect(markdown).toContain("**Possible SQL injection**");
    expect(markdown).toContain("**What:**");
    expect(markdown).toContain("**Why it matters:**");
    expect(markdown).toContain("**Suggested fix:** Use a parameterized query.");
    expect(markdown).toContain("```suggestion\n  const query = \"SELECT * FROM inventory WHERE sku = ?\";\n```");
    expect(markdown).not.toMatch(/Veredito|Sugestão|Por que importa/);
  });

  it("uses a normal fenced snippet when the replacement is not safe to apply verbatim", () => {
    const markdown = renderInlineComment(
      {
        ...finding,
        replacement: "Move the query into a helper and then think about parameterization later.",
      },
      anchor,
    );

    expect(markdown).not.toContain("```suggestion");
    expect(markdown).toContain("```ts\nconst query = \"SELECT * FROM inventory WHERE sku = ?\";\n```");
  });

  it("rejects replacements that contain markdown fences or redaction markers", () => {
    expect(isSafeReplacement("```ts\nconst x = 1;\n```", anchor)).toBe(false);
    expect(isSafeReplacement("const apiKey = '[REDACTED:secret]';", anchor)).toBe(false);
    expect(isSafeReplacement(finding.replacement ?? "", anchor)).toBe(true);
  });

  it("degrades a suggestion when the anchored range starts on a previous block closer", () => {
    const mismatched: CommentAnchor = {
      path: "src/inventory.ts",
      startLine: 11,
      startSide: "RIGHT",
      line: 13,
      side: "RIGHT",
      originalLines: [
        "}",
        "",
        "export function adjustStock(item: InventoryItem, delta: number): InventoryItem {",
      ],
    };

    const markdown = renderInlineComment(
      {
        ...finding,
        replacement:
          "export function adjustStock(item: InventoryItem, delta: number): InventoryItem {\n  return item;\n}",
      },
      mismatched,
    );

    expect(markdown).not.toContain("```suggestion");
    expect(markdown).toContain("```ts");
  });
});
