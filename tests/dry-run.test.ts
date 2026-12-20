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
    expect(result.comment).toContain("pr-0-run-local");
    expect(result.findingsCount).toBeGreaterThan(0);
    expect(result.comment).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.comment).not.toContain("synthetic_live_key_9f3a2c1b0d8e7f6a");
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
