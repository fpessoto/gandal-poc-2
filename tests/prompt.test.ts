import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "../src/review/prompt.js";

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
  });
});
