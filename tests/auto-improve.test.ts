import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAutoImproveCliArgs } from "../src/improve/cli.js";
import { fetchLowScoringSignals, isLowScoringSignal } from "../src/improve/fetch.js";
import { dryRunImproveScores } from "../src/improve/fixtures.js";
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
});
