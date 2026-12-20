import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseAutoImproveCliArgs } from "../src/improve/cli.js";
import {
  DEFAULT_AUTO_IMPROVE_MAX_TRACES,
  fetchLowScoringSignals,
  isLowScoringSignal,
} from "../src/improve/fetch.js";
import { dryRunImproveScores } from "../src/improve/fixtures.js";
import {
  LANGFUSE_OBSERVATIONS_READ_PATH,
  LANGFUSE_SCORES_READ_PATH,
} from "../src/observability/langfuse-query.js";
import {
  groupFailuresBySkill,
  proposeSkillImprovements,
  renderProposalReport,
} from "../src/improve/propose.js";
import {
  assertDraftPullRequest,
  assertSafeBranchName,
  assertSkillOnlyPaths,
  isAllowedSkillPath,
} from "../src/improve/safety.js";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("auto-improve grouping and safety", () => {
  it("keeps only low-scoring feedback and eval scores", () => {
    const scores = dryRunImproveScores();
    expect(scores.filter(isLowScoringSignal).map((score) => score.name).sort()).toEqual(
      ["pr_comment_feedback", "precision", "recall"].sort(),
    );
  });

  it("groups recurring failures by skill file", async () => {
    const signals = await fetchLowScoringSignals({ dryRun: true });
    const groups = groupFailuresBySkill(signals);

    expect(signals).toHaveLength(3);
    expect(groups.map((group) => group.skillPath).sort()).toEqual(
      [
        ".agents/skills/correctness-and-bugs.md",
        ".agents/skills/critic-and-verifier.md",
        ".agents/skills/security-and-secrets.md",
      ].sort(),
    );
  });

  it("defaults to dry-run and refuses unsafe edit targets", () => {
    expect(parseAutoImproveCliArgs([]).dryRun).toBe(true);
    expect(parseAutoImproveCliArgs([]).maxTraces).toBe(DEFAULT_AUTO_IMPROVE_MAX_TRACES);
    expect(parseAutoImproveCliArgs(["--max-traces", "4"]).maxTraces).toBe(4);
    expect(() => parseAutoImproveCliArgs(["--max-traces", "0"])).toThrow(/positive integer/);
    expect(parseAutoImproveCliArgs(["--open-pr"]).openPr).toBe(true);
    expect(parseAutoImproveCliArgs(["--open-pr", "--dry-run"]).openPr).toBe(false);

    expect(isAllowedSkillPath(".agents/skills/security-and-secrets.md")).toBe(true);
    expect(isAllowedSkillPath("src/review/pipeline.ts")).toBe(false);
    expect(isAllowedSkillPath(".agents/skills/../gandalf.yaml")).toBe(false);
    expect(() => assertSkillOnlyPaths(["README.md"])).toThrow(/only edit/);
    expect(() => assertDraftPullRequest({ draft: false })).toThrow(/draft/);
    expect(() => assertDraftPullRequest({ draft: true, merge: true })).toThrow(/never merges/);
    expect(() => assertSafeBranchName("main")).toThrow(/never pushes to main/);
    expect(() => assertSafeBranchName("gandalf/auto-improve-20261220T000000Z")).not.toThrow();
  });

  it("generates a dry-run proposal without requiring network access", async () => {
    const signals = await fetchLowScoringSignals({ dryRun: true, env: {} });
    const proposal = await proposeSkillImprovements({
      signals,
      repoRoot,
      dryRun: true,
      env: {},
    });

    expect(proposal.updates.length).toBeGreaterThan(0);
    for (const update of proposal.updates) {
      expect(isAllowedSkillPath(update.skillPath)).toBe(true);
      expect(update.content).toContain("# ");
      expect(update.content).not.toContain("hardcoded-api-key");
      expect(update.content).not.toContain("AKIAIOSFODNN7EXAMPLE");
    }

    const markdown = renderProposalReport({
      mode: "dry-run",
      proposal,
    });
    expect(markdown).toContain("# Gandalf auto-improve proposal");
    expect(markdown).toContain("never merges");
    expect(markdown).toContain("Target skill files");
    expect(markdown).toContain("Dry-run printed this proposal");
  });

  it("caps unique observation lookups and prefers recent pr_comment_feedback traces", async () => {
    const observationTraceIds: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === LANGFUSE_SCORES_READ_PATH) {
        const name = url.searchParams.get("name") ?? "";
        if (name === "pr_comment_feedback") {
          return jsonResponse({
            data: [
              scoreRecord("feedback-old", "pr_comment_feedback", 0, "trace-feedback-old", "2026-12-18T00:00:00.000Z"),
              scoreRecord("feedback-new", "pr_comment_feedback", 0, "trace-feedback-new", "2026-12-20T12:00:00.000Z"),
            ],
            meta: {},
          });
        }
        return jsonResponse({
          data: Array.from({ length: 12 }, (_, index) =>
            scoreRecord(
              `eval-${index}`,
              index % 2 === 0 ? "recall" : "precision",
              0.4,
              `trace-eval-${index}`,
              `2026-12-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
            ),
          ),
          meta: {},
        });
      }
      if (url.pathname === LANGFUSE_OBSERVATIONS_READ_PATH) {
        const traceId = url.searchParams.get("traceId") ?? "";
        observationTraceIds.push(traceId);
        return jsonResponse({
          data: [{ id: `obs-${traceId}`, traceId, name: "stage:security-and-secrets" }],
          meta: { cursor: null },
        });
      }
      throw new Error(`Unexpected Langfuse URL: ${url.toString()}`);
    });

    const defaultSignals = await fetchLowScoringSignals({
      env: {
        LANGFUSE_PUBLIC_KEY: "pk-live",
        LANGFUSE_SECRET_KEY: "sk-live",
        LANGFUSE_BASE_URL: "https://langfuse.example",
        LANGFUSE_PROJECT_ID: "proj_123",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: async () => undefined,
      minRequestIntervalMs: 0,
    });

    expect(observationTraceIds).toHaveLength(DEFAULT_AUTO_IMPROVE_MAX_TRACES);
    expect(observationTraceIds.slice(0, 2)).toEqual(["trace-feedback-new", "trace-feedback-old"]);
    expect(observationTraceIds).not.toContain("trace-eval-0");
    expect(observationTraceIds).not.toContain("trace-eval-1");
    expect(observationTraceIds).not.toContain("trace-eval-2");
    expect(observationTraceIds).toContain("trace-eval-11");
    expect(new Set(defaultSignals.map((signal) => signal.traceId)).size).toBe(DEFAULT_AUTO_IMPROVE_MAX_TRACES);

    observationTraceIds.length = 0;
    const cappedSignals = await fetchLowScoringSignals({
      maxTraces: 2,
      env: {
        LANGFUSE_PUBLIC_KEY: "pk-live",
        LANGFUSE_SECRET_KEY: "sk-live",
        LANGFUSE_BASE_URL: "https://langfuse.example",
        LANGFUSE_PROJECT_ID: "proj_123",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: async () => undefined,
      minRequestIntervalMs: 0,
    });

    expect(observationTraceIds).toEqual(["trace-feedback-new", "trace-feedback-old"]);
    expect(cappedSignals.map((signal) => signal.kind)).toEqual(["feedback", "feedback"]);
  });
});

function scoreRecord(
  id: string,
  name: string,
  value: number,
  traceId: string,
  timestamp: string,
) {
  return {
    id,
    name,
    value,
    dataType: "NUMERIC",
    timestamp,
    traceId,
    subject: { kind: "trace", id: traceId },
  };
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
