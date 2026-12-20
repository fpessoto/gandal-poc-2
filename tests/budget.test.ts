import { describe, expect, it } from "vitest";
import { applyDiffBudget, countDiffFiles } from "../src/guardrails/budget.js";

function fileDiff(name: string, body: string): string {
  return [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, body, ""].join("\n");
}

describe("diff budget limiter", () => {
  it("counts files and truncates by maxFiles", () => {
    const diff = [fileDiff("a.ts", "+one"), fileDiff("b.ts", "+two"), fileDiff("c.ts", "+three")].join(
      "",
    );
    expect(countDiffFiles(diff)).toBe(3);

    const result = applyDiffBudget(diff, { maxDiffChars: 10_000, maxFiles: 2 });
    expect(result.truncatedFiles).toBe(true);
    expect(result.fileCount).toBe(2);
    expect(result.diff).toContain("a.ts");
    expect(result.diff).toContain("b.ts");
    expect(result.diff).not.toContain("c.ts");
  });

  it("truncates by maxDiffChars", () => {
    const diff = fileDiff("big.ts", `+${"x".repeat(200)}`);
    const result = applyDiffBudget(diff, { maxDiffChars: 40, maxFiles: 10 });
    expect(result.truncatedChars).toBe(true);
    expect(result.diff.length).toBeGreaterThan(40);
    expect(result.diff).toContain("[GANDALF: diff truncated at 40 characters]");
  });
});
