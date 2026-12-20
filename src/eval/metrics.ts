export interface CountMetricsInput {
  expectedCount: number;
  emittedCount: number;
  matchedCount: number;
}

export interface ScoreMetrics {
  recall: number;
  precision: number;
  f1: number;
}

export function computeRecall(expectedCount: number, matchedCount: number): number {
  if (expectedCount <= 0) {
    return 1;
  }
  return clampRatio(matchedCount / expectedCount);
}

export function computePrecision(emittedCount: number, matchedCount: number): number {
  if (emittedCount <= 0) {
    return 1;
  }
  return clampRatio(matchedCount / emittedCount);
}

export function computeF1(precision: number, recall: number): number {
  if (precision + recall === 0) {
    return 0;
  }
  return clampRatio((2 * precision * recall) / (precision + recall));
}

export function computeScoreMetrics(input: CountMetricsInput): ScoreMetrics {
  const recall = computeRecall(input.expectedCount, input.matchedCount);
  const precision = computePrecision(input.emittedCount, input.matchedCount);
  return {
    recall,
    precision,
    f1: computeF1(precision, recall),
  };
}

export function computeVerdictAccuracy(matches: boolean[]): number {
  if (matches.length === 0) {
    return 1;
  }
  const hits = matches.filter(Boolean).length;
  return clampRatio(hits / matches.length);
}

export function computeSuggestionSafety(safeCount: number, suggestionCount: number): number {
  if (suggestionCount <= 0) {
    return 1;
  }
  return clampRatio(safeCount / suggestionCount);
}

export function aggregateScoreMetrics(cases: CountMetricsInput[]): ScoreMetrics {
  const totals = cases.reduce(
    (acc, item) => {
      acc.expectedCount += item.expectedCount;
      acc.emittedCount += item.emittedCount;
      acc.matchedCount += item.matchedCount;
      return acc;
    },
    { expectedCount: 0, emittedCount: 0, matchedCount: 0 },
  );
  return computeScoreMetrics(totals);
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}
