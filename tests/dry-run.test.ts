import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runReview } from "../src/review/pipeline.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const securityDiff = path.join(repoRoot, "examples/synthetic-app/diffs/security.diff");

describe("dry-run end-to-end", () => {
  it("reviews a local synthetic diff without network calls", async () => {
    const result = await runReview({
      dryRun: true,
      diffPath: securityDiff,
      repoRoot,
      env: {},
    });

    expect(result.dryRun).toBe(true);
    expect(result.provider).toBe("mock");
    expect(result.redactionCount).toBeGreaterThan(0);
    expect(result.comment).toContain("Gandalf 2.0");
    expect(result.comment).toContain("**Verdict:**");
    expect(result.comment).toContain("pr-0-run-local");
    expect(result.comment).toContain("**Why it matters:**");
    expect(result.comment).toContain("**Suggested fix:**");
    expect(result.comment).toContain("### Findings overview");
    expect(result.comment).toContain("- context-and-intent:");
    expect(result.comment).toContain("- security-and-secrets:");
    expect(result.comment).toContain("- critic-and-verifier:");
    expect(result.comment).toMatch(/Specialist findings: \d+ -> Verified final findings: \d+/);
    expect(result.comment).not.toContain("I am approving");
    expect(result.findingsCount).toBeGreaterThan(0);
    expect(result.comment).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.comment).not.toContain("synthetic_live_key_9f3a2c1b0d8e7f6a");
    expect(result.comment).not.toMatch(/Veredito|redação|Nenhum finding|Review gerado/);
  });

  it("adds clickable observability links when project and Actions env are set", async () => {
    const result = await runReview({
      dryRun: true,
      diffPath: securityDiff,
      repoRoot,
      env: {
        LANGFUSE_PROJECT_ID: "proj_123",
        LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "fpessoto/gandal-poc-2",
        GITHUB_RUN_ID: "77",
        PR_NUMBER: "2",
      },
    });

    expect(result.sessionId).toBe("pr-2-run-77");
    expect(result.comment).toContain(
      "[pr-2-run-77](https://cloud.langfuse.com/project/proj_123/sessions/pr-2-run-77)",
    );
    expect(result.comment).toContain(
      "[Actions run #77](https://github.com/fpessoto/gandal-poc-2/actions/runs/77)",
    );
  });

  it("runs through the CLI", () => {
    const cli = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "--dry-run", "--diff", securityDiff],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, GANDALF_MODEL: "gemini-3.5-flash-lite" },
      },
    );

    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain("Gandalf 2.0");
    expect(cli.stdout).toContain("Guardrails");
  });
});
