import type { ReviewOutput } from "./schema.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "./types.js";

export class MockLlmAdapter implements LlmAdapter {
  readonly provider = "mock";

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const output = buildMockReview(request.user);
    const text = JSON.stringify(output);
    const inputTokens = Math.ceil((request.system.length + request.user.length) / 4);
    const outputTokens = Math.ceil(text.length / 4);

    return {
      text,
      model: request.model,
      provider: this.provider,
      latencyMs: Date.now() - started,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
    };
  }
}

function buildMockReview(prompt: string): ReviewOutput {
  const findings: ReviewOutput["findings"] = [];
  const file = firstDiffFile(prompt) ?? "examples/synthetic-app/src/inventory.ts";

  if (prompt.includes("[REDACTED:") || /api[_-]?key/i.test(prompt) || /AKIA/.test(prompt)) {
    findings.push({
      severity: "critical",
      category: "security-and-secrets",
      file,
      line: firstAddedLine(prompt) ?? 1,
      title: "Hardcoded credential detected",
      explanation:
        "The diff introduces a credential-like value. Guardrails redacted secrets before this review.",
      suggestion: "Move secrets to environment variables or a secret manager and rotate the leaked value.",
    });
  }

  if (/SELECT \*|WHERE.*=.*\$\{|query\s*\+\s*|`SELECT/i.test(prompt)) {
    findings.push({
      severity: "high",
      category: "security-and-secrets",
      file,
      line: firstAddedLine(prompt) ?? 1,
      title: "Possible SQL injection",
      explanation: "The diff concatenates untrusted input into a SQL statement.",
      suggestion: "Use parameterized queries or a query builder.",
    });
  }

  if (/if\s*\(\s*!?\s*isAvailable/.test(prompt) || /== false/.test(prompt) || /<= 0/.test(prompt)) {
    findings.push({
      severity: "high",
      category: "correctness-and-bugs",
      file,
      line: firstAddedLine(prompt) ?? 1,
      title: "Suspicious availability check",
      explanation: "The diff appears to invert or mishandle an availability/quantity condition.",
      suggestion: "Re-check the boolean condition against the intended business rule and add a unit test.",
    });
  }

  if (/\b(foo|bar|tmp|data1|asdf)\b/.test(prompt)) {
    findings.push({
      severity: "low",
      category: "maintainability",
      file,
      line: firstAddedLine(prompt) ?? 1,
      title: "Unclear identifier",
      explanation: "The diff introduces a placeholder name that does not describe intent.",
      suggestion: "Rename the identifier to reflect the domain concept.",
    });
  }

  const verdict =
    findings.some((finding) => finding.severity === "critical" || finding.severity === "high")
      ? "request_changes"
      : findings.length > 0
        ? "comment"
        : "approve";

  return {
    summary:
      findings.length === 0
        ? "Dry-run mock review found no blocking issues in the supplied diff."
        : `Dry-run mock review found ${findings.length} issue(s) in the supplied diff.`,

    verdict,
    findings,
  };
}

function firstDiffFile(prompt: string): string | undefined {
  const match = prompt.match(/^\+\+\+ b\/(.+)$/m) ?? prompt.match(/^diff --git a\/\S+ b\/(.+)$/m);
  return match?.[1];
}

function firstAddedLine(prompt: string): number | undefined {
  const hunk = prompt.match(/^@@ -\d+(?:,\d+)? \+(\d+)/m);
  return hunk ? Number(hunk[1]) : undefined;
}
