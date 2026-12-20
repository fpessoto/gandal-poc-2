import type { LangfuseObservationRecord, LangfuseScoreRecord } from "../observability/langfuse-query.js";

export const DRY_RUN_LOW_FEEDBACK_TRACE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
export const DRY_RUN_LOW_RECALL_TRACE = "cccccccccccccccccccccccccccccccc";
export const DRY_RUN_LOW_PRECISION_TRACE = "dddddddddddddddddddddddddddddddd";

export function dryRunImproveScores(): LangfuseScoreRecord[] {
  return [
    {
      id: "score-feedback-low",
      name: "pr_comment_feedback",
      value: 0,
      dataType: "NUMERIC",
      source: "API",
      comment: "GitHub -1 from reviewer-b on inline comment",
      metadata: {
        repo: "fpessoto/gandal-poc-2",
        pr_number: 3,
        category: "security",
        stage: "security",
      },
      traceId: DRY_RUN_LOW_FEEDBACK_TRACE,
      subject: { kind: "trace", id: DRY_RUN_LOW_FEEDBACK_TRACE },
    },
    {
      id: "score-recall-low",
      name: "recall",
      value: 0.5,
      dataType: "NUMERIC",
      source: "API",
      comment: "Golden dataset case missed a correctness finding",
      metadata: { case_id: "eval-case" },
      traceId: DRY_RUN_LOW_RECALL_TRACE,
      subject: { kind: "trace", id: DRY_RUN_LOW_RECALL_TRACE },
    },
    {
      id: "score-precision-low",
      name: "precision",
      value: 0.4,
      dataType: "NUMERIC",
      source: "API",
      comment: "Golden dataset case reported a false positive",
      metadata: { case_id: "eval-case" },
      traceId: DRY_RUN_LOW_PRECISION_TRACE,
      subject: { kind: "trace", id: DRY_RUN_LOW_PRECISION_TRACE },
    },
    {
      id: "score-feedback-high",
      name: "pr_comment_feedback",
      value: 1,
      dataType: "NUMERIC",
      traceId: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    },
  ];
}

export function dryRunImproveObservations(traceId: string): LangfuseObservationRecord[] {
  if (traceId === DRY_RUN_LOW_FEEDBACK_TRACE) {
    return [
      {
        id: "obs-sec",
        traceId,
        name: "stage:security-and-secrets",
        type: "GENERATION",
        metadata: { stage: "security-and-secrets", role: "specialist" },
      },
    ];
  }
  if (traceId === DRY_RUN_LOW_RECALL_TRACE) {
    return [
      {
        id: "obs-corr",
        traceId,
        name: "stage:correctness-and-bugs",
        type: "GENERATION",
        metadata: { stage: "correctness-and-bugs", role: "specialist" },
      },
    ];
  }
  if (traceId === DRY_RUN_LOW_PRECISION_TRACE) {
    return [
      {
        id: "obs-crit",
        traceId,
        name: "stage:critic-and-verifier",
        type: "GENERATION",
        metadata: { stage: "critic-and-verifier", role: "critic" },
      },
      {
        id: "obs-maint",
        traceId,
        name: "stage:maintainability",
        type: "GENERATION",
        metadata: { stage: "maintainability", role: "specialist" },
      },
    ];
  }
  return [];
}
