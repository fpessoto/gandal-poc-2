import { parseUnifiedDiff, resolveCommentAnchor } from "../github/diff.js";
import { isSafeReplacement, renderSuggestionOrSnippet } from "../github/inline-comment.js";
import type { Finding } from "../llm/schema.js";

export interface SuggestionSafetyResult {
  suggestionCount: number;
  safeCount: number;
  unsafeCount: number;
  rate: number;
}

export function evaluateSuggestionSafety(findings: Finding[], diffText: string): SuggestionSafetyResult {
  const diff = parseUnifiedDiff(diffText);
  let suggestionCount = 0;
  let safeCount = 0;

  for (const finding of findings) {
    const anchor = resolveCommentAnchor(diff, finding);
    const rendered = renderSuggestionOrSnippet(finding, anchor);
    const emittedSuggestion = Boolean(rendered?.startsWith("```suggestion"));
    const attemptedReplacement = Boolean(finding.replacement);

    if (!emittedSuggestion && !attemptedReplacement) {
      continue;
    }

    suggestionCount += 1;
    const safe =
      Boolean(finding.replacement) &&
      isSafeReplacement(finding.replacement ?? "", anchor) &&
      emittedSuggestion;
    if (safe) {
      safeCount += 1;
    }
  }

  return {
    suggestionCount,
    safeCount,
    unsafeCount: suggestionCount - safeCount,
    rate: suggestionCount === 0 ? 1 : safeCount / suggestionCount,
  };
}
