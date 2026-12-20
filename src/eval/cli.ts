#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { renderJsonReport, renderMarkdownReport } from "./report.js";
import { runEvaluation } from "./run.js";

export interface EvalCliArgs {
  dryRun: boolean;
  json: boolean;
  datasetDir?: string;
  repoRoot?: string;
  help: boolean;
}

export function parseEvalCliArgs(argv: string[]): EvalCliArgs {
  const args: EvalCliArgs = { dryRun: false, json: false, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run" || token === "--mock") {
      args.dryRun = true;
      continue;
    }
    if (token === "--json") {
      args.json = true;
      continue;
    }
    if (token === "--dataset") {
      args.datasetDir = argv[i + 1];
      i += 1;
      continue;
    }
    if (token === "--repo-root") {
      args.repoRoot = argv[i + 1];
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
  const args = parseEvalCliArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  try {
    const report = await runEvaluation({
      dryRun: args.dryRun,
      datasetDir: args.datasetDir ? path.resolve(args.datasetDir) : undefined,
      repoRoot: args.repoRoot,
    });
    process.stdout.write(args.json ? renderJsonReport(report) : renderMarkdownReport(report));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Gandalf eval failed: ${message}\n`);
    return 1;
  }
}

function printHelp(): void {
  process.stdout.write(`Gandalf 2.0 Golden Dataset evaluation

Usage:
  npm run eval -- [--dry-run|--mock] [--json] [--dataset <dir>] [--repo-root <path>]

Dry-run uses the deterministic mock reviewer and does not call external LLM APIs.
Live mode calls the configured LLM adapter and posts Langfuse traces and scores
when LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set.
`);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  const code = await main();
  process.exit(code);
}
