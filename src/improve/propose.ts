import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadAgentConfig } from "../config/load.js";
import { runEvaluation, type EvalReport } from "../eval/run.js";
import { extractJsonObject } from "../llm/schema.js";
import { createLlmGateway } from "../llm/gateway.js";
import type { LlmAdapter, LlmRequest, LlmResponse } from "../llm/types.js";
import { createTimeout } from "../guardrails/timeout.js";
import type { LowScoreSignal } from "./fetch.js";
import {
  assertGenericSkillContent,
  assertSkillOnlyPaths,
  isAllowedSkillPath,
  skillPathForStage,
} from "./safety.js";

export interface SkillFailureGroup {
  skillPath: string;
  stage: string;
  signals: LowScoreSignal[];
  patterns: string[];
}

export interface ProposedSkillUpdate {
  skillPath: string;
  rationale: string;
  content: string;
}

export interface ImproveProposal {
  groups: SkillFailureGroup[];
  updates: ProposedSkillUpdate[];
  evidenceMarkdown: string;
}

export const IMPROVE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["updates"],
  properties: {
    updates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["skillFile", "rationale", "content"],
        properties: {
          skillFile: { type: "string" },
          rationale: { type: "string" },
          content: { type: "string" },
        },
      },
    },
  },
} as const;

export function groupFailuresBySkill(signals: LowScoreSignal[]): SkillFailureGroup[] {
  const groups = new Map<string, SkillFailureGroup>();

  for (const signal of signals) {
    const skillPath =
      signal.skillPath ??
      (signal.stage ? skillPathForStage(signal.stage) : undefined) ??
      (signal.category ? skillPathForStage(signal.category) : undefined) ??
      ".agents/skills/critic-and-verifier.md";
    const stage = path.basename(skillPath, ".md");
    const existing = groups.get(skillPath) ?? {
      skillPath,
      stage,
      signals: [],
      patterns: [],
    };
    existing.signals.push(signal);
    existing.patterns.push(describePattern(signal));
    groups.set(skillPath, existing);
  }

  return [...groups.values()].sort((left, right) => right.signals.length - left.signals.length);
}

export async function proposeSkillImprovements(options: {
  signals: LowScoreSignal[];
  repoRoot: string;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  llm?: LlmAdapter;
  fetchImpl?: typeof fetch;
}): Promise<ImproveProposal> {
  const groups = groupFailuresBySkill(options.signals);
  const loaded = await loadAgentConfig({ repoRoot: options.repoRoot, env: options.env });
  const llm =
    options.llm ??
    (options.dryRun
      ? new MockImproveAdapter()
      : createLlmGateway({
          provider: loaded.config.provider,
          env: options.env,
          fetchImpl: options.fetchImpl,
        }));

  const timeout = createTimeout(loaded.config.limits.timeoutSeconds);
  try {
    const skillContents = new Map<string, string>();
    for (const skill of loaded.skills) {
      skillContents.set(path.posix.join(".agents", skill.path), skill.content);
    }

    const updates: ProposedSkillUpdate[] = [];
    for (const group of groups.slice(0, 2)) {
      const current =
        skillContents.get(group.skillPath) ??
        (await readFile(path.join(options.repoRoot, group.skillPath), "utf8"));
      const completion = await llm.complete({
        system: buildImproveSystemPrompt(),
        user: buildImproveUserPrompt(group, current),
        model: loaded.config.model,
        signal: timeout.signal,
        jsonSchema: IMPROVE_JSON_SCHEMA as unknown as Record<string, unknown>,
      });
      const parsed = parseImproveOutput(completion.text);
      for (const update of parsed) {
        const skillPath = normalizeSkillFile(update.skillFile, group.skillPath);
        assertSkillOnlyPaths([skillPath]);
        assertGenericSkillContent(update.content);
        if (update.content.trim() === current.trim() && skillPath === group.skillPath) {
          continue;
        }
        updates.push({
          skillPath,
          rationale: update.rationale,
          content: ensureTrailingNewline(update.content),
        });
      }
    }

    const unique = dedupeUpdates(updates);
    assertSkillOnlyPaths(unique.map((update) => update.skillPath));

    return {
      groups,
      updates: unique,
      evidenceMarkdown: renderEvidence(options.signals, groups),
    };
  } finally {
    timeout.cancel();
  }
}

export async function validateProposalAgainstGoldenDataset(options: {
  repoRoot: string;
  updates: ProposedSkillUpdate[];
  live?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<EvalReport> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gandalf-auto-improve-"));
  try {
    await cp(path.join(options.repoRoot, ".agents"), path.join(tempRoot, ".agents"), { recursive: true });
    await cp(path.join(options.repoRoot, "evals"), path.join(tempRoot, "evals"), { recursive: true });
    for (const update of options.updates) {
      assertSkillOnlyPaths([update.skillPath]);
      await writeFile(path.join(tempRoot, update.skillPath), update.content, "utf8");
    }
    return await runEvaluation({
      dryRun: !options.live,
      repoRoot: tempRoot,
      env: options.env,
      fetchImpl: options.fetchImpl,
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

export function renderProposalReport(input: {
  mode: "dry-run" | "live";
  proposal: ImproveProposal;
  evalReport?: EvalReport;
  openedPrUrl?: string;
  skippedReason?: string;
}): string {
  const lines = [
    "# Gandalf auto-improve proposal",
    "",
    `- Mode: \`${input.mode}\``,
    "- Safety: human-in-the-loop only. This command never merges a pull request and never pushes to `main`.",
    "",
    "## Evidence",
    "",
    input.proposal.evidenceMarkdown,
    "",
    "## Target skill files",
    "",
  ];

  if (input.proposal.updates.length === 0) {
    lines.push("No skill updates were proposed.", "");
  } else {
    for (const update of input.proposal.updates) {
      lines.push(`### \`${update.skillPath}\``, "", update.rationale, "");
    }
  }

  lines.push("## Eval verification", "");
  if (input.evalReport) {
    lines.push(
      `- Mode: \`${input.evalReport.mode}\``,
      `- recall: ${input.evalReport.aggregate.recall.toFixed(3)}`,
      `- precision: ${input.evalReport.aggregate.precision.toFixed(3)}`,
      `- f1: ${input.evalReport.aggregate.f1.toFixed(3)}`,
      `- verdict_accuracy: ${input.evalReport.aggregate.verdictAccuracy.toFixed(3)}`,
      "",
    );
  } else {
    lines.push("Eval verification was not run.", "");
  }

  if (input.skippedReason) {
    lines.push("## Status", "", input.skippedReason, "");
  } else if (input.openedPrUrl) {
    lines.push("## Draft pull request", "", input.openedPrUrl, "");
  } else {
    lines.push(
      "## Status",
      "",
      "Dry-run printed this proposal and wrote no files. Re-run with `--open-pr` to open a draft pull request for human approval.",
      "",
    );
  }

  return lines.join("\n");
}

class MockImproveAdapter implements LlmAdapter {
  readonly provider = "mock";

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const skillPath =
      request.user.match(/Target skill file: (\.agents\/skills\/[A-Za-z0-9._-]+\.md)/)?.[1] ??
      ".agents/skills/critic-and-verifier.md";
    const current = request.user.split("Current skill content:\n")[1]?.trim() ?? "# Skill";
    const rule = genericRuleForSkill(skillPath);
    const content = current.includes(rule) ? current : `${current.trim()}\n${rule}\n`;
    const text = JSON.stringify({
      updates: [
        {
          skillFile: skillPath,
          rationale:
            "Add a generic verification rule so recurring false positives or misses are handled without encoding dataset-specific examples.",
          content,
        },
      ],
    });
    return {
      text,
      model: request.model,
      provider: this.provider,
      latencyMs: 1,
      usage: { inputTokens: 32, outputTokens: 32, totalTokens: 64 },
    };
  }
}

function genericRuleForSkill(skillPath: string): string {
  if (skillPath.endsWith("security-and-secrets.md")) {
    return "- Require concrete evidence in the added lines before reporting a security finding, and keep the explanation tied to the changed code.";
  }
  if (skillPath.endsWith("correctness-and-bugs.md")) {
    return "- Recheck boundary conditions, removed guards, and silent failure paths before deciding that a correctness issue is absent.";
  }
  if (skillPath.endsWith("maintainability.md")) {
    return "- Flag maintainability issues only when the changed code makes the next edit harder; skip purely cosmetic nits.";
  }
  if (skillPath.endsWith("context-and-intent.md")) {
    return "- Keep the intent brief factual and never treat a suspected defect as intended behavior.";
  }
  return "- Drop a candidate finding only when the diff or the intent brief clearly disproves it; keep findings that describe a real defect.";
}

function buildImproveSystemPrompt(): string {
  return [
    "You improve Gandalf pull-request review skills.",
    "Return ONLY JSON with key updates: an array of { skillFile, rationale, content }.",
    "skillFile must be a path under .agents/skills/ ending in .md.",
    "content must be the full updated markdown skill file.",
    "Propose a small, surgical change: add or tighten one or two generic rules.",
    "Never hardcode dataset case ids, fixture strings, secrets, file names from evals, or one-off test examples.",
    "Write every rationale in clear English.",
  ].join("\n");
}

function buildImproveUserPrompt(group: SkillFailureGroup, current: string): string {
  return [
    `Target skill file: ${group.skillPath}`,
    `Failure count: ${group.signals.length}`,
    "Observed failure patterns:",
    ...group.patterns.map((pattern) => `- ${pattern}`),
    "",
    "Current skill content:",
    current,
  ].join("\n");
}

function parseImproveOutput(raw: string): Array<{ skillFile: string; rationale: string; content: string }> {
  const parsed = extractJsonObject(raw);
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { updates?: unknown }).updates)) {
    throw new Error("Auto-improve model output did not contain an updates array.");
  }
  const updates = (parsed as { updates: unknown[] }).updates;
  return updates.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`Auto-improve update ${index} was not an object.`);
    }
    const record = item as Record<string, unknown>;
    if (typeof record.skillFile !== "string" || typeof record.content !== "string") {
      throw new Error(`Auto-improve update ${index} is missing skillFile or content.`);
    }
    return {
      skillFile: record.skillFile,
      rationale: typeof record.rationale === "string" ? record.rationale : "Surgical skill update.",
      content: record.content,
    };
  });
}

function normalizeSkillFile(skillFile: string, fallback: string): string {
  const trimmed = skillFile.trim().replace(/\\/g, "/");
  if (isAllowedSkillPath(trimmed)) {
    return trimmed;
  }
  const base = path.posix.basename(trimmed);
  const candidate = `.agents/skills/${base}`;
  if (isAllowedSkillPath(candidate)) {
    return candidate;
  }
  return fallback;
}

function dedupeUpdates(updates: ProposedSkillUpdate[]): ProposedSkillUpdate[] {
  const byPath = new Map<string, ProposedSkillUpdate>();
  for (const update of updates) {
    byPath.set(update.skillPath, update);
  }
  return [...byPath.values()];
}

function describePattern(signal: LowScoreSignal): string {
  const bits = [
    `${signal.kind} score ${signal.score.name}=${signal.value}`,
    signal.stage ? `stage=${signal.stage}` : undefined,
    signal.category ? `category=${signal.category}` : undefined,
    signal.traceId ? `traceId=${signal.traceId}` : undefined,
  ].filter(Boolean);
  return bits.join(" ");
}

function renderEvidence(signals: LowScoreSignal[], groups: SkillFailureGroup[]): string {
  const lines = [
    `- Low-scoring signals: ${signals.length}`,
    `- Feedback signals: ${signals.filter((signal) => signal.kind === "feedback").length}`,
    `- Eval signals: ${signals.filter((signal) => signal.kind === "eval").length}`,
    "",
  ];
  for (const signal of signals) {
    const link = signal.traceUrl ? `[${signal.traceId}](${signal.traceUrl})` : signal.traceId ?? "unknown-trace";
    lines.push(
      `- ${signal.score.name}=${signal.value} on ${link}` +
        (signal.stage ? ` (${signal.stage})` : "") +
        (signal.score.comment ? ` — ${signal.score.comment}` : ""),
    );
  }
  lines.push("", "Grouped by skill:", "");
  for (const group of groups) {
    lines.push(`- \`${group.skillPath}\`: ${group.signals.length} signal(s)`);
  }
  return lines.join("\n");
}

function ensureTrailingNewline(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}
