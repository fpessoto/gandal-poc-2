import type { CommentAnchor } from "./diff.js";

const MAX_SUGGESTION_EXTRA_LINES = 5;

export interface SuggestionSafetyOptions {
  overlapsOtherComment?: boolean;
}

export interface SuggestionSafetyResult {
  safe: boolean;
  reason?: string;
  anchor?: CommentAnchor;
}

export function evaluateSuggestionSafety(
  replacement: string,
  anchor?: CommentAnchor,
  options: SuggestionSafetyOptions = {},
): SuggestionSafetyResult {
  if (!anchor) {
    return { safe: false, reason: "missing-anchor" };
  }

  const snapped = snapAnchorBlankSeparators(anchor, replacement);
  const trimmed = replacement.replace(/\n$/, "");

  if (!trimmed.trim()) {
    return { safe: false, reason: "empty-replacement", anchor: snapped };
  }
  if (trimmed.includes("```") || trimmed.includes("[REDACTED")) {
    return { safe: false, reason: "unsafe-content", anchor: snapped };
  }
  if (/^(please|move|use|rename|extract|remove|avoid)\b/i.test(trimmed.trim()) && !looksLikeCode(trimmed)) {
    return { safe: false, reason: "not-code", anchor: snapped };
  }
  if (!looksLikeCode(trimmed)) {
    return { safe: false, reason: "not-code", anchor: snapped };
  }

  const replacementLines = trimmed.split("\n");
  const originalCount = Math.max(snapped.originalLines.length, 1);
  if (replacementLines.length > originalCount + MAX_SUGGESTION_EXTRA_LINES) {
    return { safe: false, reason: "too-many-extra-lines", anchor: snapped };
  }

  const original = snapped.originalLines.join("\n");
  if (trimmed === original) {
    return { safe: false, reason: "unchanged", anchor: snapped };
  }

  if (options.overlapsOtherComment) {
    return { safe: false, reason: "overlap", anchor: snapped };
  }

  const rangeIssue = inspectSuggestionRange(snapped.originalLines, replacementLines);
  if (rangeIssue) {
    return { safe: false, reason: rangeIssue, anchor: snapped };
  }

  return { safe: true, anchor: snapped };
}

export function isSafeReplacement(
  replacement: string,
  anchor?: CommentAnchor,
  options: SuggestionSafetyOptions = {},
): boolean {
  return evaluateSuggestionSafety(replacement, anchor, options).safe;
}

export function snapAnchorBlankSeparators(
  anchor: CommentAnchor,
  replacement?: string,
): CommentAnchor {
  const replacementLines = (replacement ?? "").replace(/\n$/, "").split("\n");
  const replacementStartsBlank = (replacementLines[0] ?? "").trim() === "";
  const replacementEndsBlank = (replacementLines.at(-1) ?? "").trim() === "";

  let start = 0;
  let end = anchor.originalLines.length - 1;

  if (!replacementStartsBlank) {
    while (start <= end && isBlank(anchor.originalLines[start] ?? "")) {
      start += 1;
    }
  }
  if (!replacementEndsBlank) {
    while (end >= start && isBlank(anchor.originalLines[end] ?? "")) {
      end -= 1;
    }
  }

  if (start === 0 && end === anchor.originalLines.length - 1) {
    return anchor;
  }
  if (start > end) {
    return anchor;
  }

  const originalStart = anchor.startLine ?? anchor.line;
  const newStart = originalStart + start;
  const newEnd = originalStart + end;
  const snapped: CommentAnchor = {
    path: anchor.path,
    line: newEnd,
    side: "RIGHT",
    originalLines: anchor.originalLines.slice(start, end + 1),
  };

  if (newStart !== newEnd) {
    snapped.startLine = newStart;
    snapped.startSide = "RIGHT";
  }

  return snapped;
}

export function commentRangesOverlap(
  left: Pick<CommentAnchor, "path" | "line" | "startLine">,
  right: Pick<CommentAnchor, "path" | "line" | "startLine">,
): boolean {
  if (left.path !== right.path) {
    return false;
  }

  const leftStart = left.startLine ?? left.line;
  const rightStart = right.startLine ?? right.line;
  return leftStart <= right.line && rightStart <= left.line;
}

function inspectSuggestionRange(originalLines: string[], replacementLines: string[]): string | undefined {
  if (originalLines.length === 0) {
    return "empty-range";
  }

  const originalFirst = firstSignificantLine(originalLines);
  const replacementFirst = firstSignificantLine(replacementLines);
  if (originalFirst && isBlockCloser(originalFirst) && !(replacementFirst && isBlockCloser(replacementFirst))) {
    return "adjacent-closer";
  }

  const originalScan = scanDelimiters(originalLines);
  if (originalScan.minCurly < 0) {
    return "adjacent-closer";
  }

  if (containsMultipleTopLevelUnits(originalLines)) {
    return "unrelated-lines";
  }

  const replacementScan = scanDelimiters(replacementLines);
  if (originalScan.curly !== replacementScan.curly) {
    return "mismatched-scope";
  }

  if (
    originalLines.length > 1 &&
    isCompleteDeclaration(replacementLines) &&
    !isCompleteDeclaration(originalLines)
  ) {
    return "mismatched-scope";
  }

  return undefined;
}

function containsMultipleTopLevelUnits(lines: string[]): boolean {
  let depth = 0;
  let opened = false;
  let completedUnit = false;

  for (const line of lines) {
    if (isBlank(line)) {
      continue;
    }
    if (completedUnit && isDeclarationStart(line)) {
      return true;
    }

    const scan = scanDelimiters([line]);
    depth += scan.curly;
    if (scan.curly > 0 || depth > 0) {
      opened = true;
    }
    if (opened && depth <= 0) {
      completedUnit = true;
      opened = false;
      depth = 0;
    }
  }

  return false;
}

function isCompleteDeclaration(lines: string[]): boolean {
  const first = firstSignificantLine(lines);
  if (!first || !isDeclarationStart(first)) {
    return false;
  }
  const scan = scanDelimiters(lines);
  return scan.curly === 0 && lines.some((line) => line.includes("{"));
}

function isDeclarationStart(line: string): boolean {
  return /^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum|const|let|var)\b/.test(
    line,
  );
}

function isBlockCloser(line: string): boolean {
  return /^\s*[}\])]+\s*[;,]?\s*$/.test(line);
}

function firstSignificantLine(lines: string[]): string | undefined {
  return lines.find((line) => !isBlank(line));
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function looksLikeCode(value: string): boolean {
  return /[{}();=]|=>|\b(const|let|var|function|return|if|await|import|export|class)\b/.test(value);
}

function scanDelimiters(lines: string[]): { curly: number; minCurly: number } {
  let curly = 0;
  let minCurly = 0;

  for (const line of lines) {
    let quote: '"' | "'" | "`" | undefined;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (!char) {
        continue;
      }

      if (quote) {
        if (char === "\\") {
          index += 1;
          continue;
        }
        if (char === quote) {
          quote = undefined;
        }
        continue;
      }

      if (char === '"' || char === "'" || char === "`") {
        quote = char;
        continue;
      }
      if (char === "/" && line[index + 1] === "/") {
        break;
      }
      if (char === "{") {
        curly += 1;
      } else if (char === "}") {
        curly -= 1;
        minCurly = Math.min(minCurly, curly);
      }
    }
  }

  return { curly, minCurly };
}
