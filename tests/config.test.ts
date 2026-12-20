import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeConfigHash, computeSkillVersion } from "../src/config/hash.js";
import { loadAgentConfig } from "../src/config/load.js";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("gandalf.yaml validation and hashes", () => {
  it("loads the declarative manifest and computes deterministic hashes", async () => {
    const first = await loadAgentConfig({ repoRoot, env: {} });
    const second = await loadAgentConfig({ repoRoot, env: {} });

    expect(first.config.agent).toBe("gandalf");
    expect(first.config.provider).toBe("gemini");
    expect(first.config.model).toBe("gemini-3.5-flash-lite");
    expect(first.config.guardrails.redactSecrets).toBe(true);
    expect(first.config.stages.map((stage) => stage.id)).toEqual([
      "context-and-intent",
      "security-and-secrets",
      "correctness-and-bugs",
      "maintainability",
      "critic-and-verifier",
    ]);
    expect(first.config.stages.map((stage) => stage.role)).toEqual([
      "context",
      "specialist",
      "specialist",
      "specialist",
      "critic",
    ]);
    expect(first.configHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.skillVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(first.configHash).toBe(second.configHash);
    expect(first.skillVersion).toBe(second.skillVersion);
    expect(first.configHash).toBe(computeConfigHash(first.config, first.skills));
    expect(first.skillVersion).toBe(computeSkillVersion(first.skills));

    const correctness = first.skills.find((skill) => skill.id === "correctness-and-bugs");
    expect(correctness?.content).toMatch(/state invariants/i);
    expect(correctness?.content).toMatch(/underflow/i);
    expect(correctness?.content).toMatch(/in-place mutation/i);
    expect(correctness?.content).toMatch(/magic thresholds/i);
    expect(correctness?.content).toMatch(/silent error swallowing/i);
    expect(correctness?.content).toMatch(/boundary conditions/i);
    expect(correctness?.content).not.toMatch(/inventory\.ts|adjustStock|applyBulkDiscount/);
  });

  it("overrides the model from GANDALF_MODEL", async () => {
    const loaded = await loadAgentConfig({
      repoRoot,
      env: { GANDALF_MODEL: "gemini-helium" },
    });
    expect(loaded.config.model).toBe("gemini-helium");
  });

  it("rejects an invalid manifest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "gandalf-config-"));
    const agents = path.join(dir, ".agents");
    await mkdir(path.join(agents, "skills"), { recursive: true });
    await writeFile(path.join(agents, "gandalf.yaml"), "agent: gandalf\n", "utf8");

    await expect(loadAgentConfig({ repoRoot: dir, env: {} })).rejects.toThrow(/Invalid/);
  });
});
