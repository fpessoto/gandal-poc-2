import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseEvalCliArgs } from "../src/eval/cli.js";
import { buildLangfuseScorePayloads, postLangfuseScores } from "../src/eval/langfuse-scores.js";
import { renderMarkdownReport } from "../src/eval/report.js";
import { evalReviewContext, runEvaluation } from "../src/eval/run.js";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("eval harness", () => {
  it("parses dry-run, mock, and json flags", () => {
    expect(parseEvalCliArgs(["--dry-run", "--json"])).toMatchObject({
      dryRun: true,
      json: true,
    });
    expect(parseEvalCliArgs(["--mock"]).dryRun).toBe(true);
  });

  it("does not leak an eval case description into PR intent context", () => {
    expect(
      evalReviewContext({
        prContext: undefined,
        ticketContext: undefined,
      }),
    ).toEqual({});

    expect(
      evalReviewContext({
        prContext: {
          title: "Prevent reservation underflow",
          body: "Fixes #12",
        },
        ticketContext: "Issue #12: quantity must remain non-negative.",
      }),
    ).toEqual({
      title: "Prevent reservation underflow",
      prContext: {
        title: "Prevent reservation underflow",
        body: "Fixes #12",
      },
      ticketContext: "Issue #12: quantity must remain non-negative.",
    });
  });

  it("runs the golden dataset in dry-run mode without network calls", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("dry-run eval must not call the network");
    });

    const report = await runEvaluation({
      dryRun: true,
      repoRoot,
      env: {
        LANGFUSE_PUBLIC_KEY: "pk-test",
        LANGFUSE_SECRET_KEY: "sk-test",
        GEMINI_API_KEY: "should-not-be-used",
        GANDALF_EVAL_CASE_DELAY_MS: "0",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(report.mode).toBe("dry-run");
    expect(report.provider).toBe("mock");
    expect(report.cases).toHaveLength(8);
    expect(report.configHash).toMatch(/^[a-f0-9]{64}$/);
    expect(report.skillVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(report.gitSha.length).toBeGreaterThan(0);
    expect(report.aggregate.recall).toBeGreaterThan(0.9);
    expect(report.aggregate.precision).toBeGreaterThan(0.9);
    expect(report.aggregate.verdictAccuracy).toBeGreaterThan(0.9);
    expect(report.cases.find((entry) => entry.id === "hardcoded-api-key")?.dlpOk).toBe(true);
    expect(report.cases.filter((entry) => entry.expectedCount === 0).every((entry) => entry.emittedCount === 0)).toBe(
      true,
    );

    const markdown = renderMarkdownReport(report);
    expect(markdown).toContain("# Gandalf Golden Dataset Evaluation");
    expect(markdown).toContain("| recall |");
    expect(markdown).toContain("skill_version");
    expect(markdown).toContain("config_hash");
    expect(markdown).toContain("suggestion_safety");
  });

  it("builds Langfuse numeric score payloads for traces and sessions", () => {
    const tracePayloads = buildLangfuseScorePayloads({
      target: { traceId: "abc123" },
      scores: {
        recall: 1,
        precision: 0.5,
        f1: 0.666,
        verdict_accuracy: 1,
        suggestion_safety: 1,
      },
      metadata: { config_hash: "hash", skill_version: "skills", model: "gemini-3.5-flash-lite", git_sha: "deadbeef" },
      idPrefix: "eval-sql",
    });

    expect(tracePayloads).toHaveLength(5);
    expect(tracePayloads[0]).toMatchObject({
      traceId: "abc123",
      name: "recall",
      value: 1,
      dataType: "NUMERIC",
    });
    expect(tracePayloads.every((payload) => payload.sessionId === undefined)).toBe(true);

    const sessionPayloads = buildLangfuseScorePayloads({
      target: { sessionId: "eval-run-local" },
      scores: {
        recall: 0.8,
        precision: 0.8,
        f1: 0.8,
        verdict_accuracy: 0.75,
        suggestion_safety: 1,
      },
    });
    expect(sessionPayloads[0]?.sessionId).toBe("eval-run-local");
    expect(sessionPayloads[0]?.traceId).toBeUndefined();
  });

  it("posts scores to /api/public/scores and skips when keys are missing", async () => {
    const missing = await postLangfuseScores({
      payloads: [
        {
          name: "recall",
          value: 1,
          dataType: "NUMERIC",
          sessionId: "eval-run-local",
        },
      ],
      env: {},
    });
    expect(missing).toEqual({ attempted: false, posted: false });

    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe("https://cloud.langfuse.com/api/public/scores");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body)) as Array<{ name: string; traceId: string }>;
      expect(body[0]?.name).toBe("recall");
      expect(body[0]?.traceId).toBe("trace-1");
      return new Response("{}", { status: 200 });
    });

    const posted = await postLangfuseScores({
      payloads: [
        {
          name: "recall",
          value: 1,
          dataType: "NUMERIC",
          traceId: "trace-1",
        },
      ],
      env: {
        LANGFUSE_PUBLIC_KEY: "pk-test",
        LANGFUSE_SECRET_KEY: "sk-test",
        LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(posted.posted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
