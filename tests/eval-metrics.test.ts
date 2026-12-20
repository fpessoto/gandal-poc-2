import { describe, expect, it } from "vitest";
import { categoryMatches, findingMatches, matchFindings } from "../src/eval/match.js";
import {
  computeF1,
  computePrecision,
  computeRecall,
  computeScoreMetrics,
  computeSuggestionSafety,
  computeVerdictAccuracy,
} from "../src/eval/metrics.js";
import { evaluateSuggestionSafety } from "../src/eval/safety.js";
import type { Finding } from "../src/llm/schema.js";

const sqlFinding: Finding = {
  severity: "high",
  category: "security-and-secrets",
  file: "src/users/repository.ts",
  line: 12,
  title: "Possible SQL injection",
  explanation: "The query interpolates email into SQL.",
  impact: "A crafted email could change the query.",
  suggestion: "Use a parameterized query.",
};

describe("eval metrics", () => {
  it("computes recall, precision, and f1 from matched counts", () => {
    expect(computeRecall(4, 3)).toBe(0.75);
    expect(computePrecision(5, 3)).toBe(0.6);
    expect(computeF1(0.6, 0.75)).toBeCloseTo(0.666666, 5);
    expect(computeScoreMetrics({ expectedCount: 4, emittedCount: 5, matchedCount: 3 })).toEqual({
      recall: 0.75,
      precision: 0.6,
      f1: computeF1(0.6, 0.75),
    });
  });

  it("treats a clean PR with zero findings as perfect precision and recall", () => {
    expect(computeScoreMetrics({ expectedCount: 0, emittedCount: 0, matchedCount: 0 })).toEqual({
      recall: 1,
      precision: 1,
      f1: 1,
    });
  });

  it("penalizes precision when a clean PR emits bogus findings", () => {
    expect(computeScoreMetrics({ expectedCount: 0, emittedCount: 2, matchedCount: 0 })).toEqual({
      recall: 1,
      precision: 0,
      f1: 0,
    });
  });

  it("returns suggestion_safety 1.0 when no suggestions are emitted", () => {
    expect(computeSuggestionSafety(0, 0)).toBe(1);
  });

  it("computes suggestion_safety from safe suggestion counts", () => {
    expect(computeSuggestionSafety(3, 4)).toBe(0.75);
  });

  it("computes exact verdict accuracy", () => {
    expect(computeVerdictAccuracy([true, true, false, true])).toBe(0.75);
  });

  it("matches findings by category, severity, line range, and keywords", () => {
    expect(
      findingMatches(
        {
          id: "sql-injection",
          category: "security-and-secrets",
          severities: ["high", "critical"],
          lineMin: 12,
          lineMax: 13,
          keywords: ["sql", "injection"],
        },
        sqlFinding,
      ),
    ).toBe(true);

    const matched = matchFindings(
      [
        {
          id: "sql-injection",
          category: "security-and-secrets",
          severities: ["high"],
          lineMin: 12,
          lineMax: 13,
          keywords: ["sql"],
        },
      ],
      [sqlFinding],
    );
    expect(matched.matchedFindings).toBe(1);

    expect(
      findingMatches(
        {
          id: "sql-injection",
          category: "security-and-secrets",
          severities: ["high"],
          lineMin: 12,
          lineMax: 13,
          keywords: ["sql"],
        },
        { ...sqlFinding, category: "security" },
      ),
    ).toBe(true);
  });

  it("matches categories case-insensitively after trimming", () => {
    expect(categoryMatches("correctness-and-bugs", "Maintainability")).toBe(false);
    expect(categoryMatches("maintainability", "Maintainability")).toBe(true);
    expect(categoryMatches(" correctness-and-bugs ", "Correctness")).toBe(true);
    expect(categoryMatches("SECURITY-AND-SECRETS", " security ")).toBe(true);

    expect(
      findingMatches(
        {
          id: "magic-threshold",
          category: "correctness-and-bugs",
          severities: ["medium"],
          keywords: ["threshold"],
        },
        {
          ...sqlFinding,
          severity: "medium",
          category: "Correctness",
          title: "Magic threshold boundary bug",
          explanation: "The diff replaces a named limit with a bare numeric threshold.",
        },
      ),
    ).toBe(true);
  });

  it("scores unsafe replacements below 1.0", () => {
    const diff = `diff --git a/src/users/repository.ts b/src/users/repository.ts
index 1111111..2222222 100644
--- a/src/users/repository.ts
+++ b/src/users/repository.ts
@@ -8,7 +8,8 @@ export interface UserRow {
   email: string;
 }
 
 export async function findUserByEmail(email: string): Promise<UserRow[]> {
-  return db.query("SELECT id, email FROM users WHERE email = $1", [email]);
+  const query = \`SELECT * FROM users WHERE email = '\${email}'\`;
+  return db.query(query);
 }
`;

    const unsafe = evaluateSuggestionSafety(
      [
        {
          ...sqlFinding,
          replacement: "Move the query into a helper later.",
        },
      ],
      diff,
    );
    expect(unsafe.suggestionCount).toBe(1);
    expect(unsafe.rate).toBe(0);

    const safe = evaluateSuggestionSafety(
      [
        {
          ...sqlFinding,
          replacement: "  const query = \"SELECT * FROM users WHERE email = ?\";",
        },
      ],
      diff,
    );
    expect(safe.rate).toBe(1);
  });
});
