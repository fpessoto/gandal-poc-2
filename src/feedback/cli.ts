#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { collectPullRequestFeedback, renderFeedbackSummary } from "./collect.js";

export interface FeedbackCliArgs {
  dryRun: boolean;
  repo?: string;
  prNumber?: number;
  help: boolean;
}

export function parseFeedbackCliArgs(argv: string[]): FeedbackCliArgs {
  const args: FeedbackCliArgs = { dryRun: false, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run" || token === "--mock") {
      args.dryRun = true;
      continue;
    }
    if (token === "--repo") {
      args.repo = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--pr") {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error("--pr must be a positive integer.");
      }
      args.prNumber = parsed;
      i += 1;
      continue;
    }
    if (token === "--help" || token === "-h") {
      args.help = true;
    }
  }

  return args;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: FeedbackCliArgs;
  try {
    args = parseFeedbackCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (args.help) {
    printHelp();
    return 0;
  }

  try {
    const result = await collectPullRequestFeedback({
      dryRun: args.dryRun,
      repo: args.repo,
      prNumber: args.prNumber,
    });
    process.stdout.write(renderFeedbackSummary(result));
    return result.langfuseError ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Gandalf feedback failed: ${message}\n`);
    return 1;
  }
}

function printHelp(): void {
  process.stdout.write(`Gandalf 2.0 online PR feedback collector

Usage:
  npm run feedback -- [--dry-run] [--repo owner/name] [--pr <number>]

Dry-run uses deterministic local fixture reactions and makes no network calls.
Live mode reads GitHub +1/-1 reactions on Gandalf inline review comments and
pull request conversation comments, then posts idempotent Langfuse scores named
pr_comment_feedback through POST /api/public/scores.
`);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  const code = await main();
  process.exit(code);
}
