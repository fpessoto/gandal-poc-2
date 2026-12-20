import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/review/prompt.js";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("review prompt builder", () => {
  it("asks the model for English, human-friendly findings with impact and a fix", () => {
    const prompt = buildSystemPrompt({
      id: "security-and-secrets",
      path: "skills/security-and-secrets.md",
      role: "specialist",
      content: "Review the pull request diff for security issues.",
    });

    expect(prompt).toContain("natural, clear English");
    expect(prompt).toContain("what this pull request changes");
    expect(prompt).toContain("impact");
    expect(prompt).toContain("practical fix");
    expect(prompt).toContain("fenced code snippet");
    expect(prompt).toContain("Avoid dry one-liners");
    expect(prompt).toContain("RIGHT side of the diff");
    expect(prompt).toContain("replacement");
    expect(prompt).toContain("Commit suggestion");
    expect(prompt).toContain("replaces that range verbatim");
    expect(prompt).toContain("closing brace of a previous function");
    expect(prompt).toContain("illustrative snippet");
    expect(prompt).toContain("never a waiver");
    expect(prompt).toContain("[REDACTED:...]");
    expect(prompt).toContain("lowercase canonical value");
  });

  it("keeps Layer 1 from laundering bugs into acceptance criteria", () => {
    const prompt = buildSystemPrompt({
      id: "context-and-intent",
      path: "skills/context-and-intent.md",
      role: "context",
      content: "Read the pull request title and body.",
    });

    expect(prompt).toContain("Never rationalize a bug");
    expect(prompt).toContain("Do not invent acceptance criteria from the diff");
  });

  it("loads skill rules that keep intent from waiving secrets and DLP placeholders", async () => {
    const context = await readFile(path.join(repoRoot, ".agents/skills/context-and-intent.md"), "utf8");
    const security = await readFile(path.join(repoRoot, ".agents/skills/security-and-secrets.md"), "utf8");
    const correctness = await readFile(path.join(repoRoot, ".agents/skills/correctness-and-bugs.md"), "utf8");
    const critic = await readFile(path.join(repoRoot, ".agents/skills/critic-and-verifier.md"), "utf8");

    expect(context).toMatch(/never rationalize a bug/i);
    expect(context).toMatch(/do not invent acceptance criteria from the diff/i);
    expect(security).toContain("[REDACTED:...]");
    expect(security).toMatch(/never a waiver/i);
    expect(security).toContain("`security`");
    expect(correctness).toMatch(/never a waiver/i);
    expect(correctness).toContain("`correctness`");
    expect(critic).toContain("[REDACTED:...]");
    expect(critic).toMatch(/never a waiver/i);
    expect(critic).toContain("`security`");
  });
});
