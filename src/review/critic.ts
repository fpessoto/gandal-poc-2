import { parseUnifiedDiff, resolveCommentAnchor, resolveDiffFile } from "../github/diff.js";
import { isSafeReplacement } from "../github/suggestion-safety.js";
import type { Finding, ReviewOutput, Severity, Verdict } from "../llm/schema.js";
import { parseReviewOutput } from "../llm/schema.js";
import { buildConsolidatedSummary } from "./consolidate.js";
import { dedupeOverlappingFindings } from "./dedupe.js";

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export interface CriticPassResult {
  review: ReviewOutput;
  specialistFindingsCount: number;
  verifiedFindingsCount: number;
  removedCount: number;
  usedFallback: boolean;
  fallbackReason?: string;
}

export function collectSpecialistFindings(stageOutputs: ReviewOutput[]): Finding[] {
  return stageOutputs.flatMap((output) => output.findings);
}

export function applyDeterministicCriticSafeguards(
  findings: Finding[],
  diffText: string,
): { findings: Finding[]; removedCount: number } {
  const anchored = findings
    .map((finding) => validateFindingAgainstDiff(finding, diffText))
    .filter((finding): finding is Finding => Boolean(finding));
  const droppedInvalid = findings.length - anchored.length;
  const deduped = dedupeOverlappingFindings(anchored);
  return {
    findings: deduped.findings.sort(
      (left, right) => SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity],
    ),
    removedCount: droppedInvalid + deduped.removedCount,
  };
}

export function fallbackCriticReview(
  specialistOutputs: ReviewOutput[],
  diffText: string,
  reason: string,
): CriticPassResult {
  const specialistFindings = collectSpecialistFindings(specialistOutputs);
  const safeguarded = applyDeterministicCriticSafeguards(specialistFindings, diffText);
  const verdict = deriveVerdictFromFindings(safeguarded.findings, specialistOutputs);
  return {
    review: {
      summary: buildConsolidatedSummary(verdict, safeguarded.findings),
      verdict,
      findings: safeguarded.findings,
    },
    specialistFindingsCount: specialistFindings.length,
    verifiedFindingsCount: safeguarded.findings.length,
    removedCount: Math.max(0, specialistFindings.length - safeguarded.findings.length),
    usedFallback: true,
    fallbackReason: reason,
  };
}

export function verifyCriticOutput(
  raw: string,
  specialistOutputs: ReviewOutput[],
  diffText: string,
): CriticPassResult {
  const parsed = parseReviewOutput(raw);
  const specialistFindings = collectSpecialistFindings(specialistOutputs);
  const safeguarded = applyDeterministicCriticSafeguards(parsed.findings, diffText);
  const verdict = deriveVerdictFromFindings(safeguarded.findings, [parsed, ...specialistOutputs]);
  return {
    review: {
      summary: buildConsolidatedSummary(verdict, safeguarded.findings),
      verdict,
      findings: safeguarded.findings,
    },
    specialistFindingsCount: specialistFindings.length,
    verifiedFindingsCount: safeguarded.findings.length,
    removedCount: Math.max(0, specialistFindings.length - safeguarded.findings.length),
    usedFallback: false,
  };
}

export function formatCriticSummaryLine(result: CriticPassResult): string {
  const removed = result.removedCount;
  const suffix =
    removed > 0 ? ` (${removed} deduplicated/filtered)` : "";
  return `Specialist findings: ${result.specialistFindingsCount} -> Verified final findings: ${result.verifiedFindingsCount}${suffix}`;
}

export function consolidateWithoutCritic(
  specialistOutputs: ReviewOutput[],
  diffText: string,
): CriticPassResult {
  const specialistFindings = collectSpecialistFindings(specialistOutputs);
  const safeguarded = applyDeterministicCriticSafeguards(specialistFindings, diffText);
  const verdict = deriveVerdictFromFindings(safeguarded.findings, specialistOutputs);
  return {
    review: {
      summary: buildConsolidatedSummary(verdict, safeguarded.findings),
      verdict,
      findings: safeguarded.findings,
    },
    specialistFindingsCount: specialistFindings.length,
    verifiedFindingsCount: safeguarded.findings.length,
    removedCount: Math.max(0, specialistFindings.length - safeguarded.findings.length),
    usedFallback: false,
  };
}

function validateFindingAgainstDiff(finding: Finding, diffText: string): Finding | undefined {
  const diff = parseUnifiedDiff(diffText);
  const file = resolveDiffFile(diff, finding.file);
  if (!file) {
    return undefined;
  }

  const next: Finding = {
    ...finding,
    file: file.path,
  };

  if (next.endLine !== undefined && next.endLine < next.line) {
    delete next.endLine;
  }

  if (next.replacement) {
    const anchor = resolveCommentAnchor(diff, next);
    if (!isSafeReplacement(next.replacement, anchor)) {
      delete next.replacement;
    }
  }

  return next;
}

function deriveVerdictFromFindings(findings: Finding[], stageOutputs: ReviewOutput[]): Verdict {
  if (findings.some((finding) => finding.severity === "critical" || finding.severity === "high")) {
    return "request_changes";
  }
  if (findings.length > 0) {
    return "comment";
  }
  if (stageOutputs.some((output) => output.verdict === "request_changes") && findings.length > 0) {
    return "request_changes";
  }
  return "approve";
}
