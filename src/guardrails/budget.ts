import { BudgetError } from "../errors.js";

export interface DiffBudgetLimits {
  maxDiffChars: number;
  maxFiles: number;
}

export interface DiffBudgetResult {
  diff: string;
  fileCount: number;
  originalFileCount: number;
  originalChars: number;
  truncated: boolean;
  truncatedFiles: boolean;
  truncatedChars: boolean;
}

const FILE_HEADER = /^diff --git /m;

export function countDiffFiles(diff: string): number {
  const matches = diff.match(/^diff --git .+$/gm);
  if (matches && matches.length > 0) {
    return matches.length;
  }

  const plusFiles = diff.match(/^\+\+\+ [^\n]+$/gm);
  return plusFiles?.length ?? (diff.trim().length > 0 ? 1 : 0);
}

export function splitDiffFiles(diff: string): string[] {
  if (!FILE_HEADER.test(diff)) {
    return diff.trim().length > 0 ? [diff] : [];
  }

  const parts = diff.split(/(?=^diff --git )/m).filter((part) => part.trim().length > 0);
  return parts;
}

export function applyDiffBudget(diff: string, limits: DiffBudgetLimits): DiffBudgetResult {
  const originalChars = diff.length;
  const files = splitDiffFiles(diff);
  const originalFileCount = files.length;
  let truncatedFiles = false;
  let truncatedChars = false;

  let selected = files;
  if (files.length > limits.maxFiles) {
    selected = files.slice(0, limits.maxFiles);
    truncatedFiles = true;
  }

  let next = selected.join("");
  if (next.length > limits.maxDiffChars) {
    next = `${next.slice(0, limits.maxDiffChars)}\n\n[GANDALF: diff truncated at ${limits.maxDiffChars} characters]\n`;
    truncatedChars = true;
  }

  if (originalFileCount === 0 && originalChars === 0) {
    throw new BudgetError("Diff is empty; nothing to review.");
  }

  return {
    diff: next,
    fileCount: Math.min(originalFileCount, limits.maxFiles),
    originalFileCount,
    originalChars,
    truncated: truncatedFiles || truncatedChars,
    truncatedFiles,
    truncatedChars,
  };
}

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  const inputPerMillion = 0.1;
  const outputPerMillion = 0.4;
  return (inputTokens * inputPerMillion + outputTokens * outputPerMillion) / 1_000_000;
}

export function assertCostBudget(spentUsd: number, maxCostUsd: number): void {
  if (spentUsd > maxCostUsd) {
    throw new BudgetError(
      `Estimated session cost $${spentUsd.toFixed(6)} exceeds maxCostUsd $${maxCostUsd.toFixed(6)}.`,
    );
  }
}
