import type { Finding, Severity } from "../llm/schema.js";

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "onto",
  "over",
  "under",
  "when",
  "then",
  "than",
  "item",
  "value",
  "code",
  "line",
  "lines",
  "file",
  "diff",
  "change",
  "issue",
  "finding",
]);

export interface DedupedFindings {
  findings: Finding[];
  removedCount: number;
}

export function findingRange(finding: Finding): { start: number; end: number } {
  const start = finding.line;
  const end = finding.endLine && finding.endLine >= finding.line ? finding.endLine : finding.line;
  return { start, end };
}

export function rangesOverlapHeavily(left: Finding, right: Finding): boolean {
  const a = findingRange(left);
  const b = findingRange(right);
  const overlapStart = Math.max(a.start, b.start);
  const overlapEnd = Math.min(a.end, b.end);
  if (overlapEnd < overlapStart) {
    return false;
  }

  const overlap = overlapEnd - overlapStart + 1;
  const shorter = Math.min(a.end - a.start + 1, b.end - b.start + 1);
  return overlap / shorter >= 0.6;
}

export function sameRootIssue(left: Finding, right: Finding): boolean {
  if (normalizePath(left.file) !== normalizePath(right.file)) {
    return false;
  }
  if (!rangesOverlapHeavily(left, right)) {
    return false;
  }
  if (normalizeCategory(left.category) === normalizeCategory(right.category)) {
    return true;
  }

  const leftTokens = significantTokens(`${left.title} ${left.explanation}`);
  const rightTokens = significantTokens(`${right.title} ${right.explanation}`);
  if (jaccard(leftTokens, rightTokens) >= 0.25) {
    return true;
  }

  const leftIdents = identifiers(`${left.title} ${left.explanation}`);
  const rightIdents = identifiers(`${right.title} ${right.explanation}`);
  return [...leftIdents].some((token) => rightIdents.has(token));
}

export function dedupeOverlappingFindings(findings: Finding[]): DedupedFindings {
  const kept: Finding[] = [];
  let removedCount = 0;

  for (const finding of findings) {
    const duplicateIndex = kept.findIndex((existing) => sameRootIssue(existing, finding));
    if (duplicateIndex === -1) {
      kept.push(finding);
      continue;
    }

    removedCount += 1;
    const existing = kept[duplicateIndex];
    if (existing && SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.severity]) {
      kept[duplicateIndex] = mergeFindings(finding, existing);
    } else if (existing) {
      kept[duplicateIndex] = mergeFindings(existing, finding);
    }
  }

  return { findings: kept, removedCount };
}

function mergeFindings(primary: Finding, secondary: Finding): Finding {
  const merged: Finding = {
    ...primary,
    explanation:
      primary.explanation === secondary.explanation
        ? primary.explanation
        : `${primary.explanation} ${secondary.explanation}`.trim(),
  };

  if (!merged.replacement && secondary.replacement) {
    merged.replacement = secondary.replacement;
  }
  if (!merged.endLine && secondary.endLine) {
    merged.endLine = secondary.endLine;
  }
  return merged;
}

function normalizePath(value: string): string {
  return value.trim().replace(/^\.\//, "").replace(/^[ab]\//, "").toLowerCase();
}

function normalizeCategory(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function significantTokens(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .split(/[^a-z0-9]+/g)
      .filter((token) => token.length >= 4 && !STOP_WORDS.has(token)),
  );
}

function identifiers(value: string): Set<string> {
  return new Set(
    [...value.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g)]
      .map((match) => match[0])
      .filter((token) => /[A-Z]/.test(token) || token.includes("_"))
      .map((token) => token.toLowerCase()),
  );
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }
  return intersection / (left.size + right.size - intersection);
}
