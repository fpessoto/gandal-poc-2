import type { Finding, ReviewOutput, Severity, Verdict } from "../llm/schema.js";

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export function consolidateReviews(stageOutputs: ReviewOutput[]): ReviewOutput {
  const findings = dedupeFindings(stageOutputs.flatMap((output) => output.findings)).sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );

  const verdict = deriveVerdict(findings, stageOutputs.map((output) => output.verdict));

  return {
    summary: buildConsolidatedSummary(verdict, findings),
    verdict,
    findings,
  };
}

export function buildConsolidatedSummary(verdict: Verdict, findings: Finding[]): string {
  const counts = countBySeverity(findings);
  const findingPhrase =
    findings.length === 0
      ? "no findings"
      : `${findings.length} finding${findings.length === 1 ? "" : "s"}`;

  switch (verdict) {
    case "approve":
      return `Gandalf found ${findingPhrase} and is approving this change.`;
    case "comment":
      return `Gandalf found ${findingPhrase} worth reading (${formatSeverityCounts(counts)}).`;
    case "request_changes":
      return `Gandalf found ${findingPhrase} that should be addressed before merge (${formatSeverityCounts(counts)}).`;
  }
}

export function countBySeverity(findings: Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const finding of findings) {
    counts[finding.severity] += 1;
  }
  return counts;
}

function formatSeverityCounts(counts: Record<Severity, number>): string {
  return (["critical", "high", "medium", "low", "info"] as Severity[])
    .filter((severity) => counts[severity] > 0)
    .map((severity) => `${counts[severity]} ${severity}`)
    .join(", ");
}

function dedupeFindings(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  const unique: Finding[] = [];
  for (const finding of findings) {
    const key = `${finding.file}:${finding.line}:${finding.title}`.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(finding);
  }
  return unique;
}

function deriveVerdict(findings: Finding[], stageVerdicts: Verdict[]): Verdict {
  if (findings.some((finding) => finding.severity === "critical" || finding.severity === "high")) {
    return "request_changes";
  }
  if (stageVerdicts.includes("request_changes")) {
    return "request_changes";
  }
  if (findings.length > 0 || stageVerdicts.includes("comment")) {
    return "comment";
  }
  return "approve";
}
