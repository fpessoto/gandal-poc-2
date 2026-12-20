import type { LoadedSkill } from "../config/schema.js";

export function buildSystemPrompt(skill: LoadedSkill): string {
  return [
    "You are Gandalf, a deterministic pull-request code reviewer.",
    "Return ONLY a JSON object with keys: summary, verdict, findings.",
    "verdict must be one of: approve, comment, request_changes.",
    "Each finding must include: severity, category, file, line, title, explanation, suggestion.",
    "severity must be one of: critical, high, medium, low, info.",
    "Never include secrets or raw credentials in the output.",
    "If the diff is clean for this stage, return an empty findings array.",
    "",
    `Current stage: ${skill.id}`,
    "Stage skill:",
    skill.content.trim(),
  ].join("\n");
}

export function buildUserPrompt(input: {
  repo: string;
  prNumber: string;
  title: string;
  diff: string;
  truncated: boolean;
}): string {
  return [
    `Repository: ${input.repo}`,
    `Pull request: ${input.prNumber}`,
    `Title: ${input.title}`,
    input.truncated ? "Note: the diff was truncated by platform budget limits." : "",
    "Unified diff (already passed through DLP redaction):",
    "```diff",
    input.diff,
    "```",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}
