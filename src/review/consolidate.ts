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
  const summaries = [
    ...new Set(
      stageOutputs
        .map((output) => output.summary.trim())
        .filter((summary) => summary.length > 0),
    ),
  ];

  return {
    summary:
      summaries.length > 0
        ? summaries.join(" ")
        : "Review completed with no stage summaries.",
    verdict,
    findings,
  };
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
