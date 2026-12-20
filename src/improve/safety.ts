import path from "node:path";

export const AUTO_IMPROVE_BRANCH_PREFIX = "gandalf/auto-improve-";
export const ALLOWED_SKILL_DIR = ".agents/skills";

const SKILL_FILE_PATTERN = /^\.agents\/skills\/[A-Za-z0-9._-]+\.md$/;

export function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isAllowedSkillPath(filePath: string): boolean {
  const normalized = normalizeRepoPath(filePath);
  if (normalized.includes("..") || path.isAbsolute(normalized)) {
    return false;
  }
  return SKILL_FILE_PATTERN.test(normalized);
}

export function assertSkillOnlyPaths(filePaths: string[]): void {
  if (filePaths.length === 0) {
    throw new Error("Auto-improve refused to continue because no skill files were proposed.");
  }
  for (const filePath of filePaths) {
    if (!isAllowedSkillPath(filePath)) {
      throw new Error(
        `Auto-improve may only edit .agents/skills/*.md files. Refusing path: ${filePath}`,
      );
    }
  }
}

export function assertDraftPullRequest(input: { draft?: boolean; merge?: boolean }): void {
  if (input.merge) {
    throw new Error("Auto-improve never merges pull requests.");
  }
  if (input.draft !== true) {
    throw new Error("Auto-improve may only open draft pull requests for human review.");
  }
}

export function assertSafeBranchName(branch: string): void {
  if (branch === "main" || branch === "master") {
    throw new Error("Auto-improve never pushes to main.");
  }
  if (!branch.startsWith(AUTO_IMPROVE_BRANCH_PREFIX)) {
    throw new Error(`Auto-improve branch must start with ${AUTO_IMPROVE_BRANCH_PREFIX}`);
  }
}

export function skillPathForStage(stageOrCategory: string): string | undefined {
  const key = stageOrCategory.trim().toLowerCase();
  const aliases: Record<string, string> = {
    "security-and-secrets": ".agents/skills/security-and-secrets.md",
    security: ".agents/skills/security-and-secrets.md",
    "correctness-and-bugs": ".agents/skills/correctness-and-bugs.md",
    correctness: ".agents/skills/correctness-and-bugs.md",
    maintainability: ".agents/skills/maintainability.md",
    "context-and-intent": ".agents/skills/context-and-intent.md",
    context: ".agents/skills/context-and-intent.md",
    "critic-and-verifier": ".agents/skills/critic-and-verifier.md",
    critic: ".agents/skills/critic-and-verifier.md",
  };
  return aliases[key];
}

const DATASET_SPECIFIC_MARKERS = [
  "hardcoded-api-key",
  "sql-injection",
  "stock-underflow",
  "magic-threshold",
  "empty-catch",
  "clean-rename",
  "clean-guard",
  "clean-comment",
  "AKIAIOSFODNN7EXAMPLE",
  "synthetic_live_key_9f3a2c1b0d8e7f6a",
  "examples/synthetic-app",
];

export function assertGenericSkillContent(content: string): void {
  for (const marker of DATASET_SPECIFIC_MARKERS) {
    if (content.includes(marker)) {
      throw new Error(
        `Proposed skill content contains a dataset-specific marker (${marker}). Auto-improve only accepts generic rules.`,
      );
    }
  }
}
