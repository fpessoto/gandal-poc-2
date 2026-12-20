import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parseRepository } from "../github/client.js";
import type { ProposedSkillUpdate } from "./propose.js";
import {
  AUTO_IMPROVE_BRANCH_PREFIX,
  assertDraftPullRequest,
  assertSafeBranchName,
  assertSkillOnlyPaths,
} from "./safety.js";

const execFileAsync = promisify(execFile);

export interface OpenDraftPrResult {
  branch: string;
  url: string;
  number: number;
}

export async function openAutoImproveDraftPr(options: {
  repoRoot: string;
  updates: ProposedSkillUpdate[];
  reportMarkdown: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timestamp?: string;
}): Promise<OpenDraftPrResult> {
  const env = options.env ?? process.env;
  const updates = options.updates;
  assertSkillOnlyPaths(updates.map((update) => update.skillPath));

  const timestamp = options.timestamp ?? compactTimestamp(new Date());
  const branch = `${AUTO_IMPROVE_BRANCH_PREFIX}${timestamp}`;
  assertSafeBranchName(branch);

  for (const update of updates) {
    await writeFile(path.join(options.repoRoot, update.skillPath), update.content, "utf8");
  }

  await git(options.repoRoot, ["checkout", "-b", branch]);
  await git(options.repoRoot, ["add", "--", ...updates.map((update) => update.skillPath)]);
  const staged = await git(options.repoRoot, ["diff", "--cached", "--name-only"]);
  const stagedFiles = staged
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  assertSkillOnlyPaths(stagedFiles);

  await ensureGitIdentity(options.repoRoot, env);
  await git(options.repoRoot, [
    "commit",
    "-m",
    "Propose a human-reviewed Gandalf skill improvement",
  ]);
  await git(options.repoRoot, ["push", "-u", "origin", branch]);

  const { owner, repo } = parseRepository(env.GITHUB_REPOSITORY);
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("GITHUB_TOKEN is required to open an auto-improve draft pull request.");
  }

  const payload = {
    title: "Gandalf auto-improve: skill proposal for human review",
    head: branch,
    base: env.GITHUB_BASE_REF?.trim() || "main",
    draft: true,
    body: [
      "This draft pull request was opened by Gandalf auto-improve.",
      "",
      "A human must review the skill change, inspect the Golden Dataset eval summary, and decide whether to merge.",
      "Gandalf never auto-merges this pull request.",
      "",
      options.reportMarkdown,
    ].join("\n"),
  };
  assertDraftPullRequest({ draft: payload.draft, merge: false });

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "gandalf-poc-2",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Failed to open draft pull request (${response.status}): ${detail.slice(0, 400)}`);
  }
  const created = (await response.json()) as { html_url?: string; number?: number; draft?: boolean };
  if (created.draft === false) {
    throw new Error("GitHub created a non-draft pull request; auto-improve requires draft PRs.");
  }
  if (!created.html_url || !created.number) {
    throw new Error("GitHub did not return a pull request URL.");
  }
  return { branch, url: created.html_url, number: created.number };
}

async function git(repoRoot: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd: repoRoot });
  return stdout;
}

async function ensureGitIdentity(repoRoot: string, env: NodeJS.ProcessEnv): Promise<void> {
  const name = env.GIT_AUTHOR_NAME?.trim() || "gandalf-auto-improve";
  const email = env.GIT_AUTHOR_EMAIL?.trim() || "gandalf-auto-improve@users.noreply.github.com";
  try {
    await git(repoRoot, ["config", "user.name"]);
  } catch {
    await git(repoRoot, ["config", "user.name", name]);
  }
  try {
    await git(repoRoot, ["config", "user.email"]);
  } catch {
    await git(repoRoot, ["config", "user.email", email]);
  }
}

function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}
