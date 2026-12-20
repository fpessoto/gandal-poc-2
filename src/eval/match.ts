import type { Finding } from "../llm/schema.js";
import type { ExpectedFinding } from "./schema.js";

export interface FindingMatch {
  expectedId: string;
  findingIndex: number;
}

export interface MatchResult {
  matches: FindingMatch[];
  matchedExpected: number;
  matchedFindings: number;
  unmatchedExpected: string[];
  unmatchedFindings: number[];
}

export function matchFindings(expected: ExpectedFinding[], findings: Finding[]): MatchResult {
  const usedFindings = new Set<number>();
  const matches: FindingMatch[] = [];

  for (const matcher of expected) {
    const index = findings.findIndex(
      (finding, findingIndex) => !usedFindings.has(findingIndex) && findingMatches(matcher, finding),
    );
    if (index === -1) {
      continue;
    }
    usedFindings.add(index);
    matches.push({ expectedId: matcher.id, findingIndex: index });
  }

  const matchedExpectedIds = new Set(matches.map((match) => match.expectedId));
  return {
    matches,
    matchedExpected: matches.length,
    matchedFindings: matches.length,
    unmatchedExpected: expected.filter((item) => !matchedExpectedIds.has(item.id)).map((item) => item.id),
    unmatchedFindings: findings
      .map((_, index) => index)
      .filter((index) => !usedFindings.has(index)),
  };
}

export function findingMatches(matcher: ExpectedFinding, finding: Finding): boolean {
  if (matcher.category && !categoryMatches(matcher.category, finding.category)) {
    return false;
  }

  if (matcher.severities && !matcher.severities.includes(finding.severity)) {
    return false;
  }

  if (!lineRangeMatches(matcher, finding)) {
    return false;
  }

  const haystack = [
    finding.category,
    finding.title,
    finding.explanation,
    finding.impact,
    finding.suggestion,
    finding.file,
  ]
    .join("\n")
    .toLowerCase();

  return matcher.keywords.some((keyword) => haystack.includes(keyword.toLowerCase()));
}

export function categoryMatches(expected: string, actual: string): boolean {
  const left = normalizeCategory(expected);
  const right = normalizeCategory(actual);
  if (!left || !right) {
    return false;
  }
  return left === right || left.includes(right) || right.includes(left);
}

export function normalizeCategory(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function lineRangeMatches(matcher: ExpectedFinding, finding: Finding): boolean {
  if (matcher.lineMin === undefined && matcher.lineMax === undefined) {
    return true;
  }

  const findingStart = finding.line;
  const findingEnd =
    finding.endLine && finding.endLine >= finding.line ? finding.endLine : finding.line;
  const expectedStart = matcher.lineMin ?? matcher.lineMax ?? findingStart;
  const expectedEnd = matcher.lineMax ?? matcher.lineMin ?? findingEnd;
  return findingStart <= expectedEnd && findingEnd >= expectedStart;
}
