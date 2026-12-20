import type { Finding, Severity } from "../llm/schema.js";
import type { CommentAnchor } from "./diff.js";
import { renderGandalfMeta, type GandalfMeta } from "./meta.js";
import {
  evaluateSuggestionSafety,
  isSafeReplacement,
  type SuggestionSafetyOptions,
} from "./suggestion-safety.js";

export const FINDING_MARKER = "<!-- gandalf-finding:v1 -->";

export { isSafeReplacement };

export interface InlineCommentOptions extends SuggestionSafetyOptions {
  meta?: GandalfMeta;
}

export function renderInlineComment(
  finding: Finding,
  anchor?: CommentAnchor,
  options: InlineCommentOptions = {},
): string {
  const metaMarker = renderGandalfMeta({
    traceId: options.meta?.traceId,
    stage: options.meta?.stage ?? finding.category,
    category: options.meta?.category ?? finding.category,
  });
  const lines = [
    FINDING_MARKER,
    ...(metaMarker ? [metaMarker] : []),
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

  const suggestion = renderSuggestionOrSnippet(finding, anchor, options);
  if (suggestion) {
    lines.push("", suggestion);
  }

  return lines.join("\n").trim() + "\n";
}

export function renderSuggestionOrSnippet(
  finding: Finding,
  anchor?: CommentAnchor,
  options: SuggestionSafetyOptions = {},
): string | undefined {
  if (finding.replacement) {
    const safety = evaluateSuggestionSafety(finding.replacement, anchor, options);
    if (safety.safe) {
      return ["```suggestion", finding.replacement.replace(/\n$/, ""), "```"].join("\n");
    }
  }

  const snippet = extractFencedSnippet(finding.suggestion) ?? finding.replacement;
  if (!snippet) {
    return undefined;
  }

  const language = extractFenceLanguage(finding.suggestion) ?? "ts";
  return ["```" + language, snippet.replace(/\n$/, ""), "```"].join("\n");
}

export function isGandalfFindingComment(body: string): boolean {
  return body.includes(FINDING_MARKER);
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
