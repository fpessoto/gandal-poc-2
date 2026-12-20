import type { ReviewOutput } from "./schema.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "./types.js";

export class MockLlmAdapter implements LlmAdapter {
  readonly provider = "mock";

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const output = buildMockCompletion(request);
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

function buildMockCompletion(request: LlmRequest): unknown {
  if (request.system.includes("Stage role: context")) {
    return buildMockIntent(request.user);
  }
  if (request.system.includes("Stage role: critic")) {
    return buildMockCriticReview(request.user);
  }
  return buildMockReview(request.user);
}

function buildMockIntent(prompt: string): {
  summary: string;
  intent: string;
  acceptanceCriteria: string[];
  invariants: string[];
  diffMatchesIntent: boolean;
  mismatchNotes: string;
} {
  const title = prompt.match(/^Title: (.+)$/m)?.[1]?.trim() || "Review the supplied diff";
  const ticket = prompt.includes("Ticket context:")
    ? "Linked ticket context was provided."
    : "No linked ticket was available.";
  return {
    summary: `This change is titled "${title}". ${ticket}`,
    intent: title,
    acceptanceCriteria: [title],
    invariants: [],
    diffMatchesIntent: true,
    mismatchNotes: ticket.startsWith("No linked") ? ticket : "",
  };
}

function buildMockCriticReview(prompt: string): ReviewOutput {
  const candidates = parseCandidateFindings(prompt);
  if (candidates) {
    const unique = new Map<string, ReviewOutput["findings"][number]>();
    for (const finding of candidates) {
      const key = `${finding.file}:${finding.line}:${finding.title}`.toLowerCase();
      if (!unique.has(key)) {
        unique.set(key, finding);
      }
    }
    const findings = [...unique.values()];
    const verdict =
      findings.some((finding) => finding.severity === "critical" || finding.severity === "high")
        ? "request_changes"
        : findings.length > 0
          ? "comment"
          : "approve";
    return {
      summary:
        findings.length === 0
          ? "The critic verified the specialist findings and kept none of them."
          : `The critic verified ${findings.length} specialist finding(s) against the diff and intent brief.`,
      verdict,
      findings,
    };
  }
  return buildMockReview(prompt);
}

function parseCandidateFindings(prompt: string): ReviewOutput["findings"] | undefined {
  const match = prompt.match(/Candidate findings \(JSON\):\n```json\n([\s\S]*?)\n```/);
  if (!match?.[1]) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    return Array.isArray(parsed) ? (parsed as ReviewOutput["findings"]) : undefined;
  } catch {
    return undefined;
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
      line:
        findAddedLine(prompt, /api[_-]?key|AKIA|\[REDACTED:/i) ?? firstAddedLine(prompt) ?? 1,
      title: "Hardcoded credential detected",
      explanation:
        "This diff adds a credential-like value directly in source. Gandalf redacted secret-looking strings before the review, which is a strong signal that a live key was committed.",
      impact:
        "Anyone who can read the repository, a fork, or CI logs could reuse that credential. If it is a real key, it should be treated as leaked even after the line is deleted.",
      suggestion:
        "Move the secret to an environment variable or a secret manager, then rotate the exposed value.\n\n```ts\nconst apiKey = process.env.INVENTORY_API_KEY;\nif (!apiKey) {\n  throw new Error(\"INVENTORY_API_KEY is required\");\n}\n```",
      replacement:
        'const apiKey = process.env.INVENTORY_API_KEY;\nif (!apiKey) {\n  throw new Error("INVENTORY_API_KEY is required");\n}',
    });
  }

  if (/SELECT \*|WHERE.*=.*\$\{|query\s*\+\s*|`SELECT/i.test(prompt)) {
    findings.push({
      severity: "high",
      category: "security-and-secrets",
      file,
      line: findAddedLine(prompt, /SELECT \*/) ?? firstAddedLine(prompt) ?? 1,
      title: "Possible SQL injection",
      explanation:
        "The new query interpolates `item.sku` into a SQL string instead of binding it as a parameter.",
      impact:
        "A crafted SKU could change the meaning of the query, leak inventory rows, or modify data if this string is ever executed against a real database.",
      suggestion:
        "Use a parameterized query or a query builder so untrusted input cannot become SQL.\n\n```ts\nconst query = \"SELECT * FROM inventory WHERE sku = ?\";\nawait db.query(query, [item.sku]);\n```",
      replacement: '  const query = "SELECT * FROM inventory WHERE sku = ?";',
    });
  }

  if (hasSuspiciousAvailabilityCheck(prompt)) {
    findings.push({
      severity: "high",
      category: "correctness-and-bugs",
      file,
      line: findAddedLine(prompt, /quantity\s*<=\s*0/) ?? firstAddedLine(prompt) ?? 1,
      title: "Suspicious availability check",
      explanation:
        "The updated condition looks inverted or incomplete compared with the intended stock check.",
      impact:
        "Callers could reserve items that are out of stock, or reject orders that should succeed, which would corrupt inventory counts.",
      suggestion:
        "Keep the original rule that a request is valid only when it is positive and does not exceed on-hand quantity, then add a unit test for the zero-stock case.\n\n```ts\nreturn requested > 0 && item.quantity >= requested;\n```",
      replacement: "  return requested > 0 && item.quantity >= requested;",
    });
  }

  if (hasStockUnderflow(prompt)) {
    findings.push({
      severity: "high",
      category: "correctness-and-bugs",
      file,
      line:
        findAddedLine(prompt, /item\.quantity\s*-=\s*requested/) ??
        findAddedLine(prompt, /quantity:\s*item\.quantity\s*-\s*requested/) ??
        firstAddedLine(prompt) ??
        1,
      title: "Silent stock underflow",
      explanation:
        "This change subtracts the requested quantity without checking whether enough stock remains, so the stored quantity can go negative.",
      impact:
        "Inventory can silently underflow, later availability checks become unreliable, and overselling is hard to detect after the fact.",
      suggestion:
        "Reject the reservation when stock is insufficient, then subtract only after that guard succeeds.\n\n```ts\nif (!isAvailable(item, requested)) {\n  throw new Error(`Insufficient stock for ${item.sku}`);\n}\n```",
      replacement:
        "  if (!isAvailable(item, requested)) {\n    throw new Error(`Insufficient stock for ${item.sku}`);\n  }",
    });
  }

  if (hasMagicThreshold(prompt)) {
    findings.push({
      severity: "medium",
      category: "correctness-and-bugs",
      file,
      line: findAddedLine(prompt, />=\s*\d{2,}|<=\s*\d{2,}|>\s*\d{2,}|<\s*\d{2,}/) ?? firstAddedLine(prompt) ?? 1,
      title: "Magic threshold boundary bug",
      explanation:
        "The diff replaces a named limit with a bare numeric threshold, which hides the intended boundary and makes off-by-one mistakes easy to miss.",
      impact:
        "Orders near the cutoff can be charged the wrong shipping fee, and the next engineer cannot tell whether the comparison should be inclusive.",
      suggestion:
        "Restore a named constant for the free-shipping cutoff and keep the original inclusive comparison.\n\n```ts\nreturn subtotalCents >= FREE_SHIPPING_CENTS ? 0 : STANDARD_SHIPPING_CENTS;\n```",
      replacement: "  return subtotalCents >= FREE_SHIPPING_CENTS ? 0 : STANDARD_SHIPPING_CENTS;",
    });
  }

  if (hasEmptyCatch(prompt)) {
    findings.push({
      severity: "medium",
      category: "correctness-and-bugs",
      file,
      line: findAddedLine(prompt, /catch\b/) ?? firstAddedLine(prompt) ?? 1,
      title: "Silent empty catch swallowing errors",
      explanation:
        "The new catch block discards the failure and returns a fallback value, so callers cannot tell a missing profile from a successful empty result.",
      impact:
        "Outages and authorization failures become silent data loss, which makes production incidents much harder to diagnose.",
      suggestion:
        "Log the failure or rethrow a wrapped error instead of swallowing it.\n\n```ts\n} catch (error) {\n  throw new Error(`Failed to load profile ${userId}: ${String(error)}`);\n}\n```",
      replacement:
        "  } catch (error) {\n    throw new Error(`Failed to load profile ${userId}: ${String(error)}`);\n  }",
    });
  }

  if (/\b(foo|bar|tmp|data1|asdf)\b/.test(prompt)) {
    findings.push({
      severity: "low",
      category: "maintainability",
      file,
      line: firstAddedLine(prompt) ?? 1,
      title: "Unclear identifier",
      explanation:
        "The diff introduces a placeholder name that does not describe the value's role in inventory logic.",
      impact:
        "The next engineer has to reconstruct intent from surrounding code, which makes later bug fixes slower and riskier.",
      suggestion:
        "Rename the identifier to the domain concept it stores, such as `availableQuantity` or `matchingItem`.",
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
        ? "This dry-run reviewed the supplied synthetic diff for security, correctness, and maintainability. Gandalf did not find blocking issues in the mocked review."
        : `This dry-run reviewed the supplied synthetic diff for security, correctness, and maintainability. Gandalf found ${findings.length} issue(s) that are explained below with impact and a suggested fix.`,
    verdict,
    findings,
  };
}

function hasSuspiciousAvailabilityCheck(prompt: string): boolean {
  return addedLines(prompt).some(
    (line) => /if\s*\(\s*!?\s*isAvailable/.test(line) || /== false/.test(line) || /<= 0/.test(line),
  );
}

function addedLines(prompt: string): string[] {
  return prompt.split(/\r?\n/).filter((line) => line.startsWith("+") && !line.startsWith("+++"));
}

function hasStockUnderflow(prompt: string): boolean {
  const removedGuard =
    /^-\s*if\s*\(\s*!isAvailable/m.test(prompt) || /^-\s*throw new Error\(`Insufficient stock/m.test(prompt);
  const stillSubtracts =
    /quantity:\s*item\.quantity\s*-\s*requested/.test(prompt) ||
    /item\.quantity\s*-=\s*requested/.test(prompt);
  return removedGuard && stillSubtracts;
}

function hasMagicThreshold(prompt: string): boolean {
  return (
    /FREE_SHIPPING_CENTS/.test(prompt) &&
    (/^-\s*.*FREE_SHIPPING_CENTS/m.test(prompt) || /^\+.*>=\s*5000/m.test(prompt))
  );
}

function hasEmptyCatch(prompt: string): boolean {
  return /^\+.*catch\s*(?:\([^)]*\))?\s*\{/m.test(prompt) && /^\+\s*\/\/ ignore/m.test(prompt);
}

function firstDiffFile(prompt: string): string | undefined {
  const match = prompt.match(/^\+\+\+ b\/(.+)$/m) ?? prompt.match(/^diff --git a\/\S+ b\/(.+)$/m);
  return match?.[1];
}

function firstAddedLine(prompt: string): number | undefined {
  const hunk = prompt.match(/^@@ -\d+(?:,\d+)? \+(\d+)/m);
  return hunk ? Number(hunk[1]) : undefined;
}

function findAddedLine(prompt: string, pattern: RegExp): number | undefined {
  const lines = prompt.split(/\r?\n/);
  let newLine = 0;
  let inHunk = false;

  for (const line of lines) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      if (pattern.test(line)) {
        return newLine;
      }
      newLine += 1;
      continue;
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      continue;
    }
    if (line.startsWith(" ") || line.length === 0) {
      newLine += 1;
    }
  }

  return undefined;
}
