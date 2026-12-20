import type { Finding, Severity } from "../llm/schema.js";
import type { CommentAnchor } from "./diff.js";

export const FINDING_MARKER = "<!-- gandalf-finding:v1 -->";

const MAX_SUGGESTION_EXTRA_LINES = 5;

export function renderInlineComment(finding: Finding, anchor?: CommentAnchor): string {
  const lines = [
    FINDING_MARKER,
    `**${severityBadge(finding.severity)}** · \`${finding.category}\``,
    "",
    `**${finding.title}**`,
    "",
    `**What:** ${finding.explanation}`,
    "",
    `**Why it matters:** ${finding.impact}`,
    "",
    `**Suggested fix:** ${stripTrailingFence(finding.suggestion)}`,
  ];

  const suggestion = renderSuggestionOrSnippet(finding, anchor);
  if (suggestion) {
    lines.push("", suggestion);
  }

  return lines.join("\n").trim() + "\n";
}

export function renderSuggestionOrSnippet(
  finding: Finding,
  anchor?: CommentAnchor,
): string | undefined {
  if (finding.replacement && isSafeReplacement(finding.replacement, anchor)) {
    return ["```suggestion", finding.replacement.replace(/\n$/, ""), "```"].join("\n");
  }

  const snippet = extractFencedSnippet(finding.suggestion) ?? finding.replacement;
  if (!snippet) {
    return undefined;
  }

  const language = extractFenceLanguage(finding.suggestion) ?? "ts";
  return ["```" + language, snippet.replace(/\n$/, ""), "```"].join("\n");
}

export function isSafeReplacement(replacement: string, anchor?: CommentAnchor): boolean {
  if (!anchor) {
    return false;
  }

  const trimmed = replacement.replace(/\n$/, "");
  if (!trimmed.trim()) {
    return false;
  }
  if (trimmed.includes("```") || trimmed.includes("[REDACTED")) {
    return false;
  }
  if (/^(please|move|use|rename|extract|remove|avoid)\b/i.test(trimmed.trim()) && !looksLikeCode(trimmed)) {
    return false;
  }
  if (!looksLikeCode(trimmed)) {
    return false;
  }

  const replacementLines = trimmed.split("\n");
  const originalCount = Math.max(anchor.originalLines.length, 1);
  if (replacementLines.length > originalCount + MAX_SUGGESTION_EXTRA_LINES) {
    return false;
  }

  const original = anchor.originalLines.join("\n");
  return trimmed !== original;
}

export function isGandalfFindingComment(body: string): boolean {
  return body.includes(FINDING_MARKER);
}

function looksLikeCode(value: string): boolean {
  return /[{}();=]|=>|\b(const|let|var|function|return|if|await|import|export|class)\b/.test(value);
}

function extractFencedSnippet(suggestion: string): string | undefined {
  const match = suggestion.match(/```[^\n]*\n([\s\S]*?)```/);
  return match?.[1]?.replace(/\n$/, "");
}

function extractFenceLanguage(suggestion: string): string | undefined {
  const match = suggestion.match(/```([A-Za-z0-9_+-]*)\n/);
  const language = match?.[1]?.trim();
  return language ? language : undefined;
}

function stripTrailingFence(suggestion: string): string {
  return suggestion.replace(/\n*```[\s\S]*```\s*$/, "").trim();
}

function severityBadge(severity: Severity): string {
  switch (severity) {
    case "critical":
      return "Critical";
    case "high":
      return "High";
    case "medium":
      return "Medium";
    case "low":
      return "Low";
    case "info":
      return "Info";
  }
}
