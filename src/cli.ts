#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { GandalfError } from "./errors.js";
import { runReview } from "./review/pipeline.js";

export interface CliArgs {
  dryRun: boolean;
  diffPath?: string;
  repoRoot?: string;
  prTitle?: string;
  prBody?: string;
  ticketContextPath?: string;
  help: boolean;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = { dryRun: false, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (token === "--diff") {
      args.diffPath = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--repo-root") {
      args.repoRoot = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--pr-title") {
      args.prTitle = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--pr-body") {
      args.prBody = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--ticket-context") {
      args.ticketContextPath = argv[i + 1];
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
  const args = parseCliArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  try {
    const ticketContext = args.ticketContextPath
      ? await readFile(path.resolve(args.ticketContextPath), "utf8")
      : undefined;
    const result = await runReview({
      dryRun: args.dryRun,
      diffPath: args.diffPath ? path.resolve(args.diffPath) : undefined,
      repoRoot: args.repoRoot,
      title: args.prTitle,
      prContext: {
        title: args.prTitle,
        body: args.prBody,
      },
      ticketContext,
    });
    process.stdout.write(result.comment);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof GandalfError ? error.code : "UNEXPECTED";
    process.stderr.write(`Gandalf failed [${code}]: ${message}\n`);
    return 1;
  }
}

function printHelp(): void {
  process.stdout.write(`Gandalf 2.0 PR reviewer

Usage:
  gandalf [--dry-run --diff <path>] [--repo-root <path>] [--pr-title <text>] [--pr-body <text>] [--ticket-context <path>]

Live mode reads the current pull request from GitHub Actions env vars.
Dry-run mode reviews a local diff with no network calls.
Optional --pr-title, --pr-body, and --ticket-context supply Layer 1 intent context.
`);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  const code = await main();
  process.exit(code);
}
